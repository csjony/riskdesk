// The workflow tests run on MemoryRepo, and on PostgreSQL too when TEST_DATABASE_URL is set,
// so both stores keep the same behaviour.

import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import list from "../data/watchlist.json" with { type: "json" };
import { verify } from "../src/audit.js";
import { MemoryRepo } from "../src/memory-repo.js";
import { migrate, PgRepo } from "../src/pg-repo.js";
import type { Repo } from "../src/repo.js";
import type { ListEntry } from "../src/screening.js";
import { Service, type Actor } from "../src/service.js";
import { customer, min, T0, tx } from "./helpers.js";

const maya: Actor = { name: "maya", role: "analyst" };
const ola: Actor = { name: "ola", role: "lead" };
const sam: Actor = { name: "sam", role: "lead" };

const url = process.env.TEST_DATABASE_URL;
const pool = url ? new pg.Pool({ connectionString: url }) : null;
afterAll(async () => { await pool?.end(); });

const stores: [string, () => Promise<Repo>][] = [["memory", async () => new MemoryRepo()]];
if (pool) {
  stores.push(["postgres", async () => {
    await pool.query("drop schema public cascade; create schema public");
    await migrate(pool);
    return PgRepo.fromPool(pool);
  }]);
}

describe.each(stores)("workflow on %s", (_name, make) => {
  let repo: Repo;
  let svc: Service;
  let n = 0;
  beforeEach(async () => {
    repo = await make();
    n = 0;
    svc = new Service(repo, { now: () => T0, id: (p) => `${p}-${++n}`, watchlist: list.entries as ListEntry[] });
    await repo.upsertCustomer(customer);
  });

  const structuring = async () => {
    await svc.ingest(tx("deposit", 9_500, min(-3000)));
    await svc.ingest(tx("deposit", 9_800, min(-1500)));
    return svc.ingest(tx("deposit", 9_900, T0));
  };

  it("raises an alert only when the score reaches review", async () => {
    expect(await svc.ingest(tx("deposit", 120, min(-9000)))).toMatchObject({ decision: "allow", alertId: null });
    const r = await structuring();
    expect(r).toMatchObject({ decision: "review", score: 60 });
    const [a] = await repo.listAlerts({ status: "open" });
    expect(a).toMatchObject({ id: r.alertId, customerId: "c1", hits: [expect.objectContaining({ ruleId: "structuring" })] });
  });

  it("keeps a burst of payments as one alert that grows, not one alert per payment", async () => {
    for (let i = 0; i < 5; i++) await svc.ingest(tx("transfer_out", 20, min(-9 + i), { counterparty: `ACC-${i}` }));
    const first = await svc.ingest(tx("transfer_out", 20, min(-3), { counterparty: "ACC-5" }));
    const again = await svc.ingest(tx("transfer_out", 20, min(-2), { counterparty: "ACC-6" }));
    expect(again.alertId).toBe(first.alertId);
    const open = await repo.listAlerts({ status: "open" });
    expect(open).toHaveLength(1);
    expect(open[0]!.hits[0]!.reason).toBe("7 outgoing payments in ten minutes.");
    expect((await repo.auditLog()).filter((e) => e.action === "alert.updated")).toHaveLength(1);
  });

  it("loads the context from the store, across customers for devices and payees", async () => {
    for (const id of ["c2", "c3", "c4", "c5"]) await repo.upsertCustomer({ ...customer, id });
    for (const [i, id] of ["c2", "c3", "c4", "c5"].entries()) {
      await svc.ingest(tx("transfer_out", 300, min(-60 + i), { customerId: id, counterparty: "ACC-MULE", deviceId: "shared" }));
    }
    const r = await svc.ingest(tx("transfer_out", 300, T0, { counterparty: "ACC-MULE", deviceId: "shared" }));
    expect(r.hits.map((h) => h.ruleId).sort()).toEqual(["mule_fan_in", "shared_device"]);
    expect(r.hits.find((h) => h.ruleId === "mule_fan_in")?.details).toMatchObject({ customers: 5 });
  });

  it("account takeover uses the latest profile change", async () => {
    await svc.ingest(tx("transfer_out", 40, min(-20000), { counterparty: "ACC-OLD" }));
    await repo.addProfileChange("c1", "email_change", min(-90));
    const r = await svc.ingest(tx("transfer_out", 1_200, T0, { counterparty: "ACC-NEW" }));
    expect(r.hits.map((h) => h.ruleId)).toContain("account_takeover");
  });

  it("closes a case only with a different lead's approval", async () => {
    const { alertId } = await structuring();
    const c = await svc.openCase([alertId!], maya);
    expect(c).toMatchObject({ priority: "medium", status: "open", assignee: "maya" });
    expect(c.dueAt.getTime() - T0.getTime()).toBe(3 * 86_400_000);
    await expect(svc.openCase([alertId!], maya)).rejects.toThrow("already in a case");

    await svc.addNote(c.id, maya, "Three cash deposits at different branches.");
    await expect(svc.propose(c.id, maya, "report_filed", "  ")).rejects.toThrow("a reason is required");
    await svc.propose(c.id, ola, "report_filed", "Pattern matches structuring.");
    await expect(svc.decide(c.id, maya, true)).rejects.toThrow("only a lead");
    await expect(svc.decide(c.id, ola, true)).rejects.toThrow("can't approve it");
    await expect(svc.decide(c.id, sam, false)).rejects.toThrow("say why");
    const back = await svc.decide(c.id, sam, false, "Add the branch details first.");
    expect(back).toMatchObject({ status: "open", proposed: null });

    await svc.propose(c.id, maya, "report_filed", "Branch details added; pattern matches structuring.");
    const closed = await svc.decide(c.id, sam, true);
    expect(closed).toMatchObject({ status: "closed", closed: { disposition: "report_filed", approvedBy: "sam" } });
    expect((await repo.getAlert(alertId!))?.status).toBe("closed");
    await expect(svc.addNote(c.id, maya, "late")).rejects.toThrow("closed");
  });

  it("screening: potential matches need review, and only a lead confirms", async () => {
    const clean = await svc.screenCustomer(customer);
    expect(clean.status).toBe("clear");
    const risky = { ...customer, id: "c9", name: "Evgenia Oriol", dob: "1985-01-30", country: "LV" };
    await repo.upsertCustomer(risky);
    const s = await svc.screenCustomer(risky);
    expect(s).toMatchObject({ status: "potential_match", matches: [expect.objectContaining({ entry: expect.objectContaining({ id: "SAN-1006" }) })] });
    await expect(svc.reviewScreening(s.id, maya, "confirmed", "Same person")).rejects.toThrow("only a lead");
    expect(await svc.reviewScreening(s.id, ola, "confirmed", "Name, date of birth and country match")).toMatchObject({ status: "confirmed", reviewedBy: "ola" });
    await expect(svc.reviewScreening(s.id, ola, "dismissed", "x")).rejects.toThrow("only a potential match");
  });

  it("writes every change to a verifiable audit chain", async () => {
    const { alertId } = await structuring();
    const c = await svc.openCase([alertId!], maya);
    await svc.propose(c.id, maya, "false_positive", "Payroll deposits, documented.");
    await svc.decide(c.id, ola, true);
    const log = await repo.auditLog();
    expect(log.map((e) => e.action)).toEqual(["alert.raised", "case.opened", "case.proposed", "case.closed"]);
    expect(verify(log)).toEqual({ ok: true, count: 4 });
    expect(await svc.verifyAudit()).toMatchObject({ ok: true });
    expect((await repo.auditLog({ entity: "case", entityId: c.id })).map((e) => e.actor)).toEqual(["maya", "maya", "ola"]);
  });

  it("a failed change writes nothing", async () => {
    const { alertId } = await structuring();
    const c = await svc.openCase([alertId!], maya);
    const before = (await repo.auditLog()).length;
    await expect(svc.decide(c.id, ola, true)).rejects.toThrow("nothing to approve");
    expect((await repo.auditLog()).length).toBe(before);
  });
});

describe.runIf(pool)("postgres only", () => {
  it("refuses edits to the audit log and keeps the chain under concurrent writes", async () => {
    await pool!.query("drop schema public cascade; create schema public");
    await migrate(pool!);
    const repo = PgRepo.fromPool(pool!);
    await Promise.all(Array.from({ length: 20 }, (_, i) =>
      repo.tx((r) => r.appendAudit({ at: T0.toISOString(), actor: `w${i}`, action: "test", entity: "x", entityId: String(i), data: { i } }))));
    expect(verify(await repo.auditLog())).toEqual({ ok: true, count: 20 });
    await expect(pool!.query("update audit_log set actor='mallory' where seq=1")).rejects.toThrow("append-only");
    await expect(pool!.query("delete from audit_log where seq=1")).rejects.toThrow("append-only");
  });

  it("the database itself refuses a self-approved closure", async () => {
    const repo = PgRepo.fromPool(pool!);
    await repo.upsertCustomer(customer);
    const at = new Date();
    await expect(repo.saveCase({ id: "CASE-X", customerId: "c1", alertIds: [], status: "closed", priority: "low", assignee: "maya", openedAt: at, dueAt: at,
      proposed: { disposition: "false_positive", by: "maya", reason: "r", at }, closed: { disposition: "false_positive", approvedBy: "maya", at }, notes: [] }))
      .rejects.toThrow("four_eyes");
  });
});
