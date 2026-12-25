import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { hashToken, parseTokens } from "../src/auth.js";
import { MemoryRepo } from "../src/memory-repo.js";
import { Service } from "../src/service.js";
import { customer } from "./helpers.js";

const tokens = parseTokens([
  `payments:ingest:${hashToken("ingest-test-token")}`,
  `maya:analyst:${hashToken("maya-test-token")}`,
  `ola:lead:${hashToken("ola-test-token")}`,
].join(","));
const as = (t: string) => ({ authorization: `Bearer ${t}-test-token` });

describe("API", () => {
  let app: ReturnType<typeof buildApp>;
  beforeEach(async () => {
    const repo = new MemoryRepo();
    await repo.upsertCustomer(customer);
    app = buildApp(repo, new Service(repo), tokens);
  });
  const post = (url: string, who: string, payload: unknown) => app.inject({ method: "POST", url, headers: as(who), payload: payload as object });

  it("needs a known token, and the right kind", async () => {
    expect((await app.inject({ url: "/v1/alerts" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/v1/alerts", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/v1/alerts", headers: as("ingest") })).statusCode).toBe(403);
    expect((await post("/v1/transactions", "maya", {})).statusCode).toBe(403);
    expect((await app.inject({ url: "/healthz" })).json()).toEqual({ ok: true });
  });

  it("validates transactions", async () => {
    const r = await post("/v1/transactions", "ingest", { id: "t1", customerId: "c1", kind: "deposit", amount: -5, currency: "eur" });
    expect(r.statusCode).toBe(400);
    expect(r.json().issues.map((i: { path: string }) => i.path).sort()).toEqual(["amount", "currency"]);
  });

  it("scores a transaction, then an analyst works the alert through a case", async () => {
    const base = { customerId: "c1", kind: "deposit", currency: "EUR" };
    for (const [i, amount] of [9_400, 9_700, 9_900].entries()) {
      const r = await post("/v1/transactions", "ingest", { ...base, id: `t${i}`, amount, createdAt: `2026-12-10T0${i}:00:00Z` });
      expect(r.statusCode).toBe(201);
      if (i === 2) expect(r.json()).toMatchObject({ decision: "review", score: 60, rules: [{ id: "structuring" }] });
    }
    const [alert] = (await app.inject({ url: "/v1/alerts?status=open", headers: as("maya") })).json();
    const detail = (await app.inject({ url: `/v1/alerts/${alert.id}`, headers: as("maya") })).json();
    expect(detail.transactions).toHaveLength(3);

    const c = (await post("/v1/cases", "maya", { alertIds: [alert.id] })).json();
    expect((await post(`/v1/cases/${c.id}/propose`, "maya", { disposition: "nope", reason: "x" })).statusCode).toBe(400);
    expect((await post(`/v1/cases/${c.id}/propose`, "maya", { disposition: "report_filed", reason: "Structuring." })).statusCode).toBe(200);
    expect((await post(`/v1/cases/${c.id}/decision`, "maya", { approve: true })).statusCode).toBe(403);
    expect((await post(`/v1/cases/${c.id}/decision`, "ola", { approve: true })).json()).toMatchObject({ status: "closed" });
    expect((await app.inject({ url: "/v1/audit/verify", headers: as("ola") })).json()).toEqual({ ok: true, count: 4 });
    expect((await post("/v1/cases/CASE-404/notes", "maya", { text: "x" })).statusCode).toBe(404);
  });

  it("rejects malformed token config", () => {
    expect(() => parseTokens("bob:admin:abc")).toThrow("must be name:role:sha256hex");
  });
});
