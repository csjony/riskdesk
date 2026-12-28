// Storage behind the service. MemoryRepo backs the tests and the demo build; PgRepo
// (pg-repo.ts) backs the server. Both pass the same contract tests.

import type { AuditEntry } from "./audit.js";
import type { Match } from "./screening.js";
import type { Context, Customer, Decision, Hit, Transaction } from "./types.js";

export type AlertStatus = "open" | "in_case" | "closed";
export type CaseStatus = "open" | "pending_approval" | "closed";
export type Disposition = "false_positive" | "fraud_confirmed" | "report_filed" | "customer_contacted";
export type ProfileChangeKind = "password_reset" | "email_change" | "phone_change";

export interface Alert {
  id: string;
  transactionId: string;
  customerId: string;
  score: number;
  decision: Exclude<Decision, "allow">;
  hits: Hit[];
  status: AlertStatus;
  caseId: string | null;
  createdAt: Date;
}

export interface Note { at: Date; author: string; text: string }

export interface Case {
  id: string;
  customerId: string;
  alertIds: string[];
  status: CaseStatus;
  priority: "low" | "medium" | "high";
  assignee: string | null;
  openedAt: Date;
  dueAt: Date;
  proposed: { disposition: Disposition; by: string; reason: string; at: Date } | null;
  closed: { disposition: Disposition; approvedBy: string; at: Date } | null;
  notes: Note[];
}

export interface Screening {
  id: string;
  customerId: string;
  at: Date;
  matches: Match[];
  status: "clear" | "potential_match" | "confirmed" | "dismissed";
  reviewedBy: string | null;
}

export interface Repo {
  tx<T>(fn: (r: Repo) => Promise<T>): Promise<T>;
  upsertCustomer(c: Customer): Promise<void>;
  getCustomer(id: string): Promise<Customer | null>;
  listCustomers(): Promise<Customer[]>;
  addProfileChange(customerId: string, kind: ProfileChangeKind, at: Date): Promise<void>;
  insertTransaction(t: Transaction): Promise<void>;
  getTransactions(ids: string[]): Promise<Transaction[]>;
  context(t: Transaction, customer: Customer): Promise<Context>;
  insertAlert(a: Alert): Promise<void>;
  updateAlert(id: string, patch: Partial<Pick<Alert, "status" | "caseId">>): Promise<void>;
  /** Fold later hits from the same activity into an open alert. */
  extendAlert(id: string, patch: Pick<Alert, "score" | "decision" | "hits">): Promise<void>;
  getAlert(id: string): Promise<Alert | null>;
  listAlerts(filter?: { status?: AlertStatus; customerId?: string }): Promise<Alert[]>;
  saveCase(c: Case): Promise<void>;
  getCase(id: string): Promise<Case | null>;
  listCases(filter?: { status?: CaseStatus }): Promise<Case[]>;
  saveScreening(s: Screening): Promise<void>;
  listScreenings(customerId?: string): Promise<Screening[]>;
  getScreening(id: string): Promise<Screening | null>;
  /** Appends to the audit log, chaining to the last entry. Must be serialised. */
  appendAudit(e: Omit<AuditEntry, "seq" | "prevHash" | "hash">): Promise<AuditEntry>;
  auditLog(filter?: { entity?: string; entityId?: string }): Promise<AuditEntry[]>;
}

const DAY = 86_400_000;

/** Builds the rule context from a customer's past transactions; shared by both repos' tests. */
export function buildContext(t: Transaction, customer: Customer, all: Transaction[], profile: { kind: ProfileChangeKind; at: Date }[]): Context {
  const before = all.filter((x) => x.id !== t.id && x.createdAt <= t.createdAt);
  const history = before.filter((x) => x.customerId === t.customerId && t.createdAt.getTime() - x.createdAt.getTime() <= 90 * DAY);
  let device: Context["device"] = null;
  if (t.deviceId) {
    const seen = [...before.filter((x) => x.deviceId === t.deviceId), t];
    device = {
      deviceId: t.deviceId,
      firstSeen: seen.reduce((m, x) => (x.createdAt < m ? x.createdAt : m), t.createdAt),
      customers: new Set(seen.map((x) => x.customerId)).size,
    };
  }
  const fanIn = t.counterparty
    ? new Set([...before.filter((x) => x.counterparty === t.counterparty && t.createdAt.getTime() - x.createdAt.getTime() <= DAY && (x.kind === "transfer_out" || x.kind === "withdrawal")).map((x) => x.customerId), t.customerId]).size
    : 0;
  const lastChange = profile.filter((p) => p.at <= t.createdAt).sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null;
  return {
    tx: t,
    customer,
    history,
    device,
    knownCounterparties: new Set(history.map((x) => x.counterparty).filter((c): c is string => !!c)),
    counterpartyFanIn: fanIn,
    lastProfileChange: lastChange,
  };
}
