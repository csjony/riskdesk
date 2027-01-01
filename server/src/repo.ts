// Storage behind the service. MemoryRepo backs the tests and the demo build; PgRepo
// (pg-repo.ts) backs the server. Both pass the same contract tests.

import type { AuditEntry } from "./audit.js";
import type { Match } from "./screening.js";
import type { Context, Customer, Decision, DeviceSeen, Hit, Transaction } from "./types.js";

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
  note?: string; // why a person has to look although nothing matched
}

/** What was answered for a transaction. Kept with it, so a retry gets the same answer. */
export interface Result {
  decision: Decision;
  score: number;
  hits: Hit[];
  alertId: string | null;
  /** Set when the customer, not the payment, is the reason: frozen, or an open sanctions match. */
  hold: string | null;
  /** Rules that failed to run. The decision is never better than review while there are any. */
  failedRules: string[];
}

export interface Repo {
  tx<T>(fn: (r: Repo) => Promise<T>): Promise<T>;
  upsertCustomer(c: Customer): Promise<void>;
  getCustomer(id: string): Promise<Customer | null>;
  /** Reads a customer and holds them until the transaction ends, so one customer's payments are scored in turn. */
  lockCustomer(id: string): Promise<Customer | null>;
  saveCustomerStatus(id: string, patch: Pick<Customer, "riskTier" | "pep"> & { frozen: Customer["frozen"] }): Promise<void>;
  listCustomers(): Promise<Customer[]>;
  addProfileChange(customerId: string, kind: ProfileChangeKind, at: Date): Promise<void>;
  insertTransaction(t: Transaction, result?: Result): Promise<void>;
  /** An alert refers to its transaction, so it's written second and noted in the result afterwards. */
  setAlertOfResult(transactionId: string, alertId: string): Promise<void>;
  getResult(transactionId: string): Promise<{ tx: Transaction; result: Result } | null>;
  getTransactions(ids: string[]): Promise<Transaction[]>;
  context(t: Transaction, customer: Customer): Promise<Context>;
  insertAlert(a: Alert): Promise<void>;
  updateAlert(id: string, patch: Partial<Pick<Alert, "status" | "caseId">>): Promise<void>;
  /** Fold later hits from the same activity into an open alert. */
  extendAlert(id: string, patch: Pick<Alert, "score" | "decision" | "hits">): Promise<void>;
  getAlert(id: string): Promise<Alert | null>;
  listAlerts(filter?: { status?: AlertStatus; customerId?: string }): Promise<Alert[]>;
  saveCase(c: Case): Promise<void>;
  /** Inside tx(), get for update: a second writer waits for the first. */
  getCase(id: string, forUpdate?: boolean): Promise<Case | null>;
  listCases(filter?: { status?: CaseStatus }): Promise<Case[]>;
  saveScreening(s: Screening): Promise<void>;
  listScreenings(customerId?: string): Promise<Screening[]>;
  getScreening(id: string, forUpdate?: boolean): Promise<Screening | null>;
  /** Appends to the audit log, chaining to the last entry. Must be serialised. */
  appendAudit(e: Omit<AuditEntry, "seq" | "prevHash" | "hash">): Promise<AuditEntry>;
  auditLog(filter?: { entity?: string; entityId?: string }): Promise<AuditEntry[]>;
}

const DAY = 86_400_000;
export const HISTORY_DAYS = 90;
export const LAST_KNOWN = 20;

/** What a store looks up across customers, as numbers, so a busy device or payee stays cheap. */
export interface Lookups {
  history: Transaction[];
  device: DeviceSeen | null;
  paidBefore: boolean;
  fanIn: number;
  lastProfileChange: Context["lastProfileChange"];
}

export function toContext(tx: Transaction, customer: Customer, l: Lookups): Context {
  return { tx, customer, history: l.history, device: l.device, counterpartyFanIn: l.fanIn, lastProfileChange: l.lastProfileChange,
    knownCounterparties: new Set(l.paidBefore && tx.counterparty ? [tx.counterparty] : []) };
}

const sends = (t: Transaction) => t.kind === "transfer_out" || t.kind === "withdrawal";

/** The same lookups as PgRepo's queries, over an array. */
export function lookup(t: Transaction, all: Transaction[], profile: { kind: ProfileChangeKind; at: Date }[]): Lookups {
  const before = all.filter((x) => x.id !== t.id && x.createdAt <= t.createdAt);
  const mine = before.filter((x) => x.customerId === t.customerId).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const recent = mine.filter((x) => t.createdAt.getTime() - x.createdAt.getTime() <= HISTORY_DAYS * DAY);
  const onDevice = t.deviceId ? [...before.filter((x) => x.deviceId === t.deviceId), t] : [];
  const payers = before.filter((x) => t.counterparty && x.counterparty === t.counterparty && sends(x) && t.createdAt.getTime() - x.createdAt.getTime() <= DAY);
  return {
    history: recent.length ? recent : mine.slice(-LAST_KNOWN),
    device: t.deviceId ? {
      deviceId: t.deviceId,
      firstSeen: onDevice.reduce((m, x) => (x.createdAt < m ? x.createdAt : m), t.createdAt),
      customers: new Set(onDevice.map((x) => x.customerId)).size,
    } : null,
    paidBefore: mine.some((x) => x.counterparty === t.counterparty && sends(x) && x.status === "completed" && (x.decision ?? "allow") === "allow"),
    fanIn: t.counterparty ? new Set([...payers.map((x) => x.customerId), t.customerId]).size : 0,
    lastProfileChange: profile.filter((p) => p.at <= t.createdAt).sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null,
  };
}
