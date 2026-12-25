// The console talks to a Backend. DemoBackend runs the real Service and MemoryRepo in the
// browser, loaded from demo.json; HttpBackend talks to the API with a bearer token.

import { verify, type AuditEntry } from "@core/audit.js";
import { MemoryRepo } from "@core/memory-repo.js";
import type { Alert, Case, Disposition, Screening } from "@core/repo.js";
import type { ListEntry } from "@core/screening.js";
import { Service, type Actor } from "@core/service.js";
import type { Customer, Rule, Transaction } from "@core/types.js";

export interface Span { name: string; spanId: string; parentId: string | null; traceId: string; startMs: number; durationMs: number; attributes: Record<string, unknown>; error: boolean }
export type RuleInfo = Omit<Rule, "evaluate"> & { hits?: number };
export interface Telemetry { latencies: number[]; scored: number; decisions: Record<string, number> }

export interface Backend {
  mode: "demo" | "live";
  asOf: Date;
  actors: Actor[];
  customers(): Promise<Map<string, Customer>>;
  alerts(): Promise<Alert[]>;
  alert(id: string): Promise<{ alert: Alert; transactions: Transaction[]; trace: Span[] | null } | null>;
  history(customerId: string): Promise<Transaction[]>;
  cases(): Promise<Case[]>;
  case(id: string): Promise<Case | null>;
  screenings(): Promise<Screening[]>;
  audit(filter?: { entity?: string; entityId?: string }): Promise<AuditEntry[]>;
  rules(): Promise<RuleInfo[]>;
  telemetry(): Promise<Telemetry | null>;
  openCase(alertIds: string[], as: Actor): Promise<Case>;
  note(caseId: string, as: Actor, text: string): Promise<Case>;
  propose(caseId: string, as: Actor, d: Disposition, reason: string): Promise<Case>;
  decide(caseId: string, as: Actor, approve: boolean, reason: string): Promise<Case>;
  reviewScreening(id: string, as: Actor, outcome: "confirmed" | "dismissed", reason: string): Promise<Screening>;
  /** Demo only: change one audit entry, to show that verification catches it. */
  tamper?(seq: number): Promise<void>;
}

const revive = (_k: string, v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) ? new Date(v) : v);

export async function demoBackend(url = "./demo.json"): Promise<Backend> {
  const raw = await (await fetch(url)).text();
  const d = JSON.parse(raw, revive);
  // Audit timestamps are hashed as strings, so put them back.
  d.audit = JSON.parse(raw).audit as AuditEntry[];
  const repo = new MemoryRepo();
  for (const c of d.customers) repo.customers.set(c.id, c);
  repo.txs = d.transactions;
  for (const p of d.profileChanges) repo.profile.set(p.customerId, [...(repo.profile.get(p.customerId) ?? []), { kind: p.kind, at: p.at }]);
  for (const a of d.alerts) repo.alerts.set(a.id, a);
  for (const c of d.cases) repo.cases.set(c.id, c);
  for (const s of d.screenings) repo.screenings.set(s.id, s);
  repo.audit = d.audit;
  let clock = new Date(d.asOf);
  let n = 500;
  const svc = new Service(repo, { now: () => (clock = new Date(clock.getTime() + 60_000)), id: (p) => `${p}-${++n}`, watchlist: d.watchlist as ListEntry[] });
  const allowed = d.latencies.length - d.alerts.length;
  return {
    mode: "demo",
    asOf: new Date(d.asOf),
    actors: [
      { name: "Maya Okafor", role: "analyst" }, { name: "Dev Ahn", role: "analyst" },
      { name: "Ola Berg", role: "lead" }, { name: "Sam Reyes", role: "lead" },
    ],
    customers: async () => new Map(d.customers.map((c: Customer) => [c.id, c])),
    alerts: () => repo.listAlerts(),
    alert: async (id) => {
      const a = await repo.getAlert(id);
      if (!a) return null;
      return { alert: a, transactions: await repo.getTransactions([...new Set(a.hits.flatMap((h) => h.transactionIds))]), trace: d.traces[id] ?? null };
    },
    history: async (cid) => repo.txs.filter((t) => t.customerId === cid),
    cases: () => repo.listCases(),
    case: (id) => repo.getCase(id),
    screenings: () => repo.listScreenings(),
    audit: (f) => repo.auditLog(f),
    rules: async () => d.rules,
    telemetry: async () => ({
      latencies: d.latencies, scored: d.latencies.length,
      decisions: { allow: allowed, review: d.alerts.filter((a: Alert) => a.decision === "review").length, block: d.alerts.filter((a: Alert) => a.decision === "block").length },
    }),
    openCase: (ids, as) => svc.openCase(ids, as),
    note: (id, as, text) => svc.addNote(id, as, text),
    propose: (id, as, dd, r) => svc.propose(id, as, dd, r),
    decide: (id, as, ok, r) => svc.decide(id, as, ok, r),
    reviewScreening: (id, as, o, r) => svc.reviewScreening(id, as, o, r),
    tamper: async (seq) => {
      const e = repo.audit.find((x) => x.seq === seq);
      if (e) e.data = { ...e.data, edited: "changed after the fact" };
    },
  };
}

export function httpBackend(base: string, token: string, me: Actor): Backend {
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(base + path, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init?.headers } });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    return JSON.parse(JSON.stringify(body), revive) as T;
  };
  const post = <T>(path: string, body: unknown) => call<T>(path, { method: "POST", body: JSON.stringify(body) });
  return {
    mode: "live",
    asOf: new Date(),
    actors: [me],
    customers: async () => new Map(),
    alerts: () => call("/v1/alerts"),
    alert: async (id) => {
      const a = await call<Alert & { transactions: Transaction[] }>(`/v1/alerts/${id}`);
      return { alert: a, transactions: a.transactions, trace: null };
    },
    history: async () => [],
    cases: () => call("/v1/cases"),
    case: async (id) => (await call<Case[]>("/v1/cases")).find((c) => c.id === id) ?? null,
    screenings: async () => [],
    audit: (f) => call(`/v1/audit?${new URLSearchParams(f as Record<string, string>)}`),
    rules: () => call("/v1/rules"),
    telemetry: async () => null,
    openCase: (alertIds) => post("/v1/cases", { alertIds }),
    note: (id, _a, text) => post(`/v1/cases/${id}/notes`, { text }),
    propose: (id, _a, disposition, reason) => post(`/v1/cases/${id}/propose`, { disposition, reason }),
    decide: (id, _a, approve, reason) => post(`/v1/cases/${id}/decision`, { approve, reason }),
    reviewScreening: (id, _a, outcome, reason) => post(`/v1/screenings/${id}/review`, { outcome, reason }),
  };
}

/** The console checks the chain itself, with the same code, instead of trusting a server's answer. */
export const verifyChain = verify;
