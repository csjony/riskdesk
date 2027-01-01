// The review workflow: score incoming transactions, raise alerts, group them into cases,
// and close cases with a second person's approval. Every change is written to the audit log
// in the same database transaction as the change itself.

import { metrics, trace } from "@opentelemetry/api";
import { verify, type Anchor } from "./audit.js";
import { decide, scoreTransaction } from "./engine.js";
import type { Alert, Case, Disposition, ProfileChangeKind, Repo, Result, Screening } from "./repo.js";
import { REPORTING_CURRENCY } from "./rules/index.js";
import { readable, screen, type ListEntry } from "./screening.js";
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
export class Unprocessable extends Error { status = 422; }

const DAY = 86_400_000;
export const CASE_SLA_DAYS = { high: 1, medium: 3, low: 7 } as const;

export interface Options {
  now?: () => Date;
  id?: (prefix: string) => string;
  watchlist?: ListEntry[];
  /** Value of one unit of each currency in the reporting currency. */
  rates?: Record<string, number>;
}

/** A sanctions match stops a customer. Being a politically exposed person is a reason for more care, not a ban. */
export const isSanctions = (list: string) => /^sanctions/i.test(list);
const HOLDS = { frozen: "The customer is frozen: a sanctions match was confirmed.", match: "A possible sanctions match is waiting for review." };

export class Service {
  private now: () => Date;
  private id: (prefix: string) => string;
  private watchlist: ListEntry[];
  private rates: Record<string, number>;

  constructor(private repo: Repo, o: Options = {}) {
    this.now = o.now ?? (() => new Date());
    this.id = o.id ?? ((p) => `${p}-${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`);
    this.watchlist = o.watchlist ?? [];
    this.rates = { ...o.rates, [REPORTING_CURRENCY]: 1 };
  }

  /**
   * Scores a transaction and stores the answer with it. Sending the same transaction again returns the
   * first answer, because a payments system that timed out has to be able to ask once more.
   */
  async ingest(input: Transaction): Promise<Result> {
    const rate = this.rates[input.currency];
    // Scoring without a rate would compare yen with euro thresholds, so refuse out loud instead.
    if (!rate) throw new Unprocessable(`no exchange rate for ${input.currency}`);
    const t: Transaction = { ...input, baseAmount: Math.round(input.amount * rate * 100) / 100 };
    return tracer.startActiveSpan("ingest transaction", async (span) => {
      span.setAttributes({ "tx.id": t.id, "tx.kind": t.kind });
      const started = performance.now();
      try {
        const { result, first } = await this.repo.tx(async (r) => {
          // One customer's payments are scored one after another. Otherwise three deposits sent at the
          // same moment would each be scored without seeing the other two.
          const customer = await r.lockCustomer(t.customerId);
          if (!customer) throw new NotFound(`no customer ${t.customerId}`);
          const earlier = await r.getResult(t.id);
          if (earlier) {
            const same = (["customerId", "kind", "amount", "currency", "counterparty"] as const).every((k) => earlier.tx[k] === t[k]);
            if (!same) throw new Conflict(`transaction ${t.id} was already scored with different details`);
            return { result: earlier.result, first: false };
          }
          const ctx = await tracer.startActiveSpan("load context", async (s) => {
            const c = await r.context(t, customer);
            s.setAttributes({ "context.history": c.history.length, "context.fan_in": c.counterpartyFanIn });
            s.end();
            return c;
          });
          const scored = scoreTransaction(ctx);
          const hold = customer.frozen ? HOLDS.frozen : (await this.openSanctionsMatch(r, t.customerId)) ? HOLDS.match : null;
          const result: Result = { ...scored, hold, alertId: null,
            decision: customer.frozen ? "block" : hold && scored.decision === "allow" ? "review" : scored.decision };
          await r.insertTransaction(t, result);
          // Only what the rules found raises an alert. A hold is in the screening queue already, and a
          // rule that fails is for the engineers (riskdesk.rule.errors), not one alert per payment.
          if (decide(scored.score) !== "allow") {
            result.alertId = await this.alert(r, t, scored);
            await r.setAlertOfResult(t.id, result.alertId);
          }
          return { result, first: true };
        });
        if (first) {
          scored.add(1, { decision: result.decision });
          for (const h of result.hits) ruleHits.add(1, { rule: h.ruleId });
        }
        span.setAttributes({ "risk.decision": result.decision, "risk.score": result.score, "alert.id": result.alertId ?? "", "tx.repeated": !first });
        return result;
      } finally {
        scoreTime.record(performance.now() - started);
        span.end();
      }
    });
  }

  private async openSanctionsMatch(r: Repo, customerId: string) {
    return (await r.listScreenings(customerId)).some((s) => s.status === "potential_match" && (s.note || s.matches.some((m) => isSanctions(m.entry.list))));
  }

  /** Raises an alert, or adds to the one this activity already has. */
  private async alert(r: Repo, t: Transaction, result: Pick<Result, "score" | "hits"> & { decision: Result["decision"]; failedRules: string[] }) {
    const rules = result.hits.map((h) => h.ruleId);
    const level = result.decision === "block" ? "block" as const : "review" as const;
    // A burst (six payments in ten minutes, then a seventh) is one piece of activity, so a hit whose
    // transactions include an open alert's transaction updates that alert instead of raising another.
    const related = new Set(result.hits.flatMap((h) => h.transactionIds));
    const same = (await r.listAlerts({ status: "open", customerId: t.customerId }))
      .find((a) => related.has(a.transactionId) && a.hits.map((h) => h.ruleId).sort().join() === [...rules].sort().join());
    const at = t.createdAt.toISOString();
    if (same) {
      await r.extendAlert(same.id, { score: Math.max(same.score, result.score), decision: same.decision === "block" ? "block" : level, hits: result.hits });
      await r.appendAudit({ at, actor: "system", action: "alert.updated", entity: "alert", entityId: same.id, data: { transactionId: t.id, score: result.score, rules } });
      return same.id;
    }
    const alert: Alert = { id: this.id("AL"), transactionId: t.id, customerId: t.customerId, score: result.score, decision: level,
      hits: result.hits, status: "open", caseId: null, createdAt: t.createdAt };
    await r.insertAlert(alert);
    await r.appendAudit({ at, actor: "system", action: "alert.raised", entity: "alert", entityId: alert.id,
      data: { transactionId: t.id, score: result.score, decision: level, rules, ...(result.failedRules.length ? { failedRules: result.failedRules } : {}) } });
    return alert.id;
  }

  /** Onboards a customer or updates their details, and screens them whenever the name, date of birth or country is new. */
  async saveCustomer(c: Pick<Customer, "id" | "name" | "country" | "dob"> & { riskTier?: Customer["riskTier"] }, actor: string) {
    return this.repo.tx(async (r) => {
      const was = await r.lockCustomer(c.id);
      const next: Customer = { createdAt: this.now(), pep: false, ...was, id: c.id, name: c.name, country: c.country, dob: c.dob, riskTier: c.riskTier ?? was?.riskTier ?? "low" };
      await r.upsertCustomer(next);
      const fresh = !was || was.name !== next.name || was.dob !== next.dob || was.country !== next.country;
      if (!was || fresh || was.riskTier !== next.riskTier) {
        await r.appendAudit({ at: this.now().toISOString(), actor, action: was ? "customer.updated" : "customer.added", entity: "customer", entityId: c.id,
          data: { riskTier: next.riskTier, country: next.country } });
      }
      const screening = fresh ? await this.runScreening(r, next, actor, this.now()) : null;
      return { customer: next, screening };
    });
  }

  /** A password, email or phone change, which the takeover rule looks for before a payment to someone new. */
  async profileChanged(customerId: string, kind: ProfileChangeKind, at: Date) {
    return this.repo.tx(async (r) => {
      if (!(await r.lockCustomer(customerId))) throw new NotFound(`no customer ${customerId}`);
      await r.addProfileChange(customerId, kind, at);
    });
  }

  /** Sanctions and PEP screening, at onboarding and whenever the list changes. */
  async screenCustomer(c: Customer, actor = "system", at = this.now()): Promise<Screening> {
    return this.repo.tx((r) => this.runScreening(r, c, actor, at));
  }

  private async runScreening(r: Repo, c: Customer, actor: string, at: Date): Promise<Screening> {
    return tracer.startActiveSpan("screen customer", async (span) => {
      try {
        const matches = screen({ name: c.name, country: c.country, dob: c.dob }, this.watchlist);
        const note = readable(c.name) ? null : "The matcher can't read this name's script, so a person has to compare it with the list.";
        const s: Screening = { id: this.id("SC"), customerId: c.id, at, matches, status: matches.length || note ? "potential_match" : "clear", reviewedBy: null,
          ...(note ? { note } : {}) };
        span.setAttributes({ "screening.matches": matches.length });
        await r.saveScreening(s);
        await r.appendAudit({ at: at.toISOString(), actor, action: "screening.run", entity: "customer", entityId: c.id,
          data: { screeningId: s.id, matches: matches.map((m) => ({ entry: m.entry.id, score: m.score })), ...(note ? { note } : {}) } });
        return s;
      } finally {
        span.end();
      }
    });
  }

  /** Confirming a sanctions match freezes the customer; confirming a PEP match marks them as high risk. */
  async reviewScreening(id: string, actor: Actor, outcome: "confirmed" | "dismissed", reason: string) {
    if (!reason.trim()) throw new Conflict("a reason is required");
    return this.repo.tx(async (r) => {
      const s = await r.getScreening(id, true);
      if (!s) throw new NotFound(`no screening ${id}`);
      if (s.status !== "potential_match") throw new Conflict("only a potential match can be reviewed");
      if (outcome === "confirmed" && actor.role !== "lead") throw new Forbidden("only a lead can confirm a match");
      const next = { ...s, status: outcome, reviewedBy: actor.name };
      await r.saveScreening(next);
      const freeze = outcome === "confirmed" && (Boolean(s.note) || s.matches.some((m) => isSanctions(m.entry.list)));
      if (outcome === "confirmed") {
        const c = await r.lockCustomer(s.customerId);
        if (!c) throw new NotFound(`no customer ${s.customerId}`);
        await r.saveCustomerStatus(c.id, freeze
          ? { riskTier: "high", pep: c.pep, frozen: { by: actor.name, at: this.now() } }
          : { riskTier: "high", pep: true, frozen: c.frozen ?? null });
      }
      await r.appendAudit({ at: this.now().toISOString(), actor: actor.name, action: `screening.${outcome}`, entity: "customer", entityId: s.customerId,
        data: { screeningId: id, reason, ...(outcome === "confirmed" ? { effect: freeze ? "customer frozen" : "customer marked high risk" } : {}) } });
      return next;
    });
  }

  /** Lifting a freeze takes a second lead, like closing a case does. */
  async unfreeze(customerId: string, actor: Actor, reason: string) {
    if (!reason.trim()) throw new Conflict("a reason is required");
    if (actor.role !== "lead") throw new Forbidden("only a lead can lift a freeze");
    return this.repo.tx(async (r) => {
      const c = await r.lockCustomer(customerId);
      if (!c) throw new NotFound(`no customer ${customerId}`);
      if (!c.frozen) throw new Conflict("the customer isn't frozen");
      if (c.frozen.by === actor.name) throw new Forbidden("the lead who confirmed the match can't lift the freeze");
      await r.saveCustomerStatus(c.id, { riskTier: c.riskTier, pep: c.pep, frozen: null });
      await r.appendAudit({ at: this.now().toISOString(), actor: actor.name, action: "customer.unfrozen", entity: "customer", entityId: c.id, data: { reason } });
      return { ...c, frozen: null };
    });
  }

  async openCase(alertIds: string[], actor: Actor) {
    return this.repo.tx(async (r) => {
      const load = async () => {
        const list: Alert[] = [];
        for (const id of new Set(alertIds)) {
          const a = await r.getAlert(id);
          if (!a) throw new NotFound("unknown alert");
          list.push(a);
        }
        return list;
      };
      // Hold the customer, then read again: another analyst may have taken an alert, or a payment grown it.
      const owner = (await load())[0]?.customerId;
      if (!owner) throw new NotFound("unknown alert");
      await r.lockCustomer(owner);
      const list = await load();
      if (new Set(list.map((a) => a.customerId)).size !== 1) throw new Conflict("a case covers one customer");
      if (list.some((a) => a.status !== "open")) throw new Conflict("an alert is already in a case");
      const top = Math.max(...list.map((a) => a.score));
      const priority = top >= 80 ? "high" : top >= 60 ? "medium" : "low";
      const openedAt = this.now();
      const c: Case = { id: this.id("CASE"), customerId: owner, alertIds: list.map((a) => a.id), status: "open", priority, assignee: actor.name,
        openedAt, dueAt: new Date(openedAt.getTime() + CASE_SLA_DAYS[priority] * DAY), proposed: null, closed: null, notes: [] };
      await r.saveCase(c);
      for (const a of list) await r.updateAlert(a.id, { status: "in_case", caseId: c.id });
      await r.appendAudit({ at: openedAt.toISOString(), actor: actor.name, action: "case.opened", entity: "case", entityId: c.id, data: { alertIds: c.alertIds, priority } });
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

  async verifyAudit(anchor?: Anchor) {
    return verify(await this.repo.auditLog(), anchor);
  }

  private async mutateCase(id: string, actor: Actor, action: string, data: Record<string, unknown>, fn: (c: Case, r: Repo) => void | Promise<void>) {
    return this.repo.tx(async (r) => {
      const c = await r.getCase(id, true);
      if (!c) throw new NotFound(`no case ${id}`);
      await fn(c, r);
      await r.saveCase(c);
      await r.appendAudit({ at: this.now().toISOString(), actor: actor.name, action, entity: "case", entityId: id, data });
      return c;
    });
  }
}
