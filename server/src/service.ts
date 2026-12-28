// The review workflow: score incoming transactions, raise alerts, group them into cases,
// and close cases with a second person's approval. Every change is written to the audit log
// in the same database transaction as the change itself.

import { metrics, trace } from "@opentelemetry/api";
import { verify } from "./audit.js";
import { scoreTransaction } from "./engine.js";
import type { Alert, Case, Disposition, Repo, Screening } from "./repo.js";
import { screen, type ListEntry } from "./screening.js";
import type { Customer, Transaction } from "./types.js";

const tracer = trace.getTracer("riskdesk.service");
const meter = metrics.getMeter("riskdesk.service");
const scored = meter.createCounter("riskdesk.transactions.scored", { description: "Transactions scored, by decision" });
const ruleHits = meter.createCounter("riskdesk.rule.hits", { description: "Rule hits, by rule" });
const scoreTime = meter.createHistogram("riskdesk.scoring.duration", { unit: "ms", description: "Time to load context and score a transaction" });
const casesClosed = meter.createCounter("riskdesk.cases.closed", { description: "Cases closed, by disposition" });

export type Role = "analyst" | "lead";
export interface Actor { name: string; role: Role }

export class Forbidden extends Error { status = 403; }
export class NotFound extends Error { status = 404; }
export class Conflict extends Error { status = 409; }

const DAY = 86_400_000;
export const CASE_SLA_DAYS = { high: 1, medium: 3, low: 7 } as const;

export interface Options {
  now?: () => Date;
  id?: (prefix: string) => string;
  watchlist?: ListEntry[];
}

export class Service {
  private now: () => Date;
  private id: (prefix: string) => string;
  private watchlist: ListEntry[];

  constructor(private repo: Repo, o: Options = {}) {
    this.now = o.now ?? (() => new Date());
    this.id = o.id ?? ((p) => `${p}-${globalThis.crypto.randomUUID().slice(0, 8)}`);
    this.watchlist = o.watchlist ?? [];
  }

  async ingest(t: Transaction) {
    return tracer.startActiveSpan("ingest transaction", async (span) => {
      const started = performance.now();
      try {
        return await this.repo.tx(async (r) => {
          const customer = await r.getCustomer(t.customerId);
          if (!customer) throw new NotFound(`no customer ${t.customerId}`);
          const ctx = await tracer.startActiveSpan("load context", async (s) => {
            const c = await r.context(t, customer);
            s.setAttributes({ "context.history": c.history.length, "context.fan_in": c.counterpartyFanIn });
            s.end();
            return c;
          });
          const result = scoreTransaction(ctx);
          await r.insertTransaction(t);
          scored.add(1, { decision: result.decision });
          for (const h of result.hits) ruleHits.add(1, { rule: h.ruleId });
          let alert: Alert | null = null;
          // A burst (six payments in ten minutes, then a seventh) is one piece of activity, so a hit whose
          // transactions include an open alert's transaction updates that alert instead of raising another.
          const related = new Set(result.hits.flatMap((h) => h.transactionIds));
          const same = result.decision === "allow" ? undefined
            : (await r.listAlerts({ status: "open", customerId: t.customerId })).find((a) => related.has(a.transactionId)
              && a.hits.map((h) => h.ruleId).sort().join() === result.hits.map((h) => h.ruleId).sort().join());
          if (same) {
            const decision = same.decision === "block" || result.decision === "block" ? "block" : "review";
            await r.extendAlert(same.id, { score: Math.max(same.score, result.score), decision, hits: result.hits });
            await r.appendAudit({ at: t.createdAt.toISOString(), actor: "system", action: "alert.updated", entity: "alert", entityId: same.id,
              data: { transactionId: t.id, score: result.score, rules: result.hits.map((h) => h.ruleId) } });
            alert = { ...same, score: Math.max(same.score, result.score), decision, hits: result.hits };
          } else if (result.decision !== "allow") {
            alert = { id: this.id("AL"), transactionId: t.id, customerId: t.customerId, score: result.score, decision: result.decision,
              hits: result.hits, status: "open", caseId: null, createdAt: t.createdAt };
            await r.insertAlert(alert);
            await r.appendAudit({ at: t.createdAt.toISOString(), actor: "system", action: "alert.raised", entity: "alert", entityId: alert.id,
              data: { transactionId: t.id, score: result.score, decision: result.decision, rules: result.hits.map((h) => h.ruleId) } });
          }
          span.setAttributes({ "risk.decision": result.decision, "risk.score": result.score, "alert.id": alert?.id ?? "" });
          return { ...result, alertId: alert?.id ?? null };
        });
      } finally {
        scoreTime.record(performance.now() - started);
        span.end();
      }
    });
  }

  /** Sanctions and PEP screening, at onboarding and whenever the list changes. */
  async screenCustomer(c: Customer, actor = "system", at = this.now()): Promise<Screening> {
    return tracer.startActiveSpan("screen customer", async (span) => {
      const matches = screen({ name: c.name, country: c.country, dob: c.dob }, this.watchlist);
      const s: Screening = { id: this.id("SC"), customerId: c.id, at, matches, status: matches.length ? "potential_match" : "clear", reviewedBy: null };
      span.setAttributes({ "screening.matches": matches.length });
      await this.repo.tx(async (r) => {
        await r.saveScreening(s);
        await r.appendAudit({ at: at.toISOString(), actor, action: "screening.run", entity: "customer", entityId: c.id,
          data: { screeningId: s.id, matches: matches.map((m) => ({ entry: m.entry.id, score: m.score })) } });
      });
      span.end();
      return s;
    });
  }

  async reviewScreening(id: string, actor: Actor, outcome: "confirmed" | "dismissed", reason: string) {
    if (!reason.trim()) throw new Conflict("a reason is required");
    return this.repo.tx(async (r) => {
      const s = await r.getScreening(id);
      if (!s) throw new NotFound(`no screening ${id}`);
      if (s.status !== "potential_match") throw new Conflict("only a potential match can be reviewed");
      // Confirming a sanctions match freezes the relationship, so it needs a lead.
      if (outcome === "confirmed" && actor.role !== "lead") throw new Forbidden("only a lead can confirm a match");
      const next = { ...s, status: outcome, reviewedBy: actor.name };
      await r.saveScreening(next);
      await r.appendAudit({ at: this.now().toISOString(), actor: actor.name, action: `screening.${outcome}`, entity: "customer", entityId: s.customerId,
        data: { screeningId: id, reason } });
      return next;
    });
  }

  async openCase(alertIds: string[], actor: Actor) {
    return this.repo.tx(async (r) => {
      const alerts = await Promise.all(alertIds.map((id) => r.getAlert(id)));
      if (!alerts.length || alerts.some((a) => !a)) throw new NotFound("unknown alert");
      const list = alerts as Alert[];
      if (new Set(list.map((a) => a.customerId)).size !== 1) throw new Conflict("a case covers one customer");
      if (list.some((a) => a.status !== "open")) throw new Conflict("an alert is already in a case");
      const top = Math.max(...list.map((a) => a.score));
      const priority = top >= 80 ? "high" : top >= 60 ? "medium" : "low";
      const openedAt = this.now();
      const c: Case = { id: this.id("CASE"), customerId: list[0]!.customerId, alertIds, status: "open", priority, assignee: actor.name,
        openedAt, dueAt: new Date(openedAt.getTime() + CASE_SLA_DAYS[priority] * DAY), proposed: null, closed: null, notes: [] };
      await r.saveCase(c);
      for (const a of list) await r.updateAlert(a.id, { status: "in_case", caseId: c.id });
      await r.appendAudit({ at: openedAt.toISOString(), actor: actor.name, action: "case.opened", entity: "case", entityId: c.id, data: { alertIds, priority } });
      return c;
    });
  }

  async addNote(caseId: string, actor: Actor, text: string) {
    return this.mutateCase(caseId, actor, "case.note", { text }, (c) => {
      if (c.status === "closed") throw new Conflict("the case is closed");
      c.notes.push({ at: this.now(), author: actor.name, text });
    });
  }

  async assign(caseId: string, actor: Actor, to: string) {
    return this.mutateCase(caseId, actor, "case.assigned", { to }, (c) => {
      if (c.status === "closed") throw new Conflict("the case is closed");
      c.assignee = to;
    });
  }

  /** Maker: the analyst proposes how to close the case. */
  async propose(caseId: string, actor: Actor, disposition: Disposition, reason: string) {
    if (!reason.trim()) throw new Conflict("a reason is required");
    return this.mutateCase(caseId, actor, "case.proposed", { disposition, reason }, (c) => {
      if (c.status !== "open") throw new Conflict("the case isn't open");
      c.status = "pending_approval";
      c.proposed = { disposition, by: actor.name, reason, at: this.now() };
    });
  }

  /** Checker: a lead who isn't the proposer approves or sends it back. */
  async decide(caseId: string, actor: Actor, approve: boolean, reason = "") {
    if (actor.role !== "lead") throw new Forbidden("only a lead can approve a closure");
    return this.mutateCase(caseId, actor, approve ? "case.closed" : "case.returned", { reason }, async (c, r) => {
      if (c.status !== "pending_approval" || !c.proposed) throw new Conflict("nothing to approve");
      if (c.proposed.by === actor.name) throw new Forbidden("the person who proposed a closure can't approve it");
      if (!approve) {
        if (!reason.trim()) throw new Conflict("say why it's going back");
        c.status = "open";
        c.notes.push({ at: this.now(), author: actor.name, text: `Sent back: ${reason}` });
        c.proposed = null;
        return;
      }
      c.status = "closed";
      c.closed = { disposition: c.proposed.disposition, approvedBy: actor.name, at: this.now() };
      for (const id of c.alertIds) await r.updateAlert(id, { status: "closed" });
      casesClosed.add(1, { disposition: c.closed.disposition });
    });
  }

  async verifyAudit() {
    return verify(await this.repo.auditLog());
  }

  private async mutateCase(id: string, actor: Actor, action: string, data: Record<string, unknown>, fn: (c: Case, r: Repo) => void | Promise<void>) {
    return this.repo.tx(async (r) => {
      const c = await r.getCase(id);
      if (!c) throw new NotFound(`no case ${id}`);
      await fn(c, r);
      await r.saveCase(c);
      await r.appendAudit({ at: this.now().toISOString(), actor: actor.name, action, entity: "case", entityId: id, data });
      return c;
    });
  }
}
