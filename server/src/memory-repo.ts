import { GENESIS, seal, type AuditEntry } from "./audit.js";
import { lookup, toContext, type Alert, type Case, type ProfileChangeKind, type Repo, type Result, type Screening } from "./repo.js";
import type { Customer, Transaction } from "./types.js";

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryRepo implements Repo {
  customers = new Map<string, Customer>();
  txs: Transaction[] = [];
  results = new Map<string, Result>();
  profile = new Map<string, { kind: ProfileChangeKind; at: Date }[]>();
  alerts = new Map<string, Alert>();
  cases = new Map<string, Case>();
  screenings = new Map<string, Screening>();
  audit: AuditEntry[] = [];
  private lock: Promise<unknown> = Promise.resolve();

  async tx<T>(fn: (r: Repo) => Promise<T>): Promise<T> {
    // One transaction at a time, like a serialisable database would appear to a single caller.
    const run = this.lock.then(() => fn(this));
    this.lock = run.catch(() => undefined);
    return run;
  }
  async upsertCustomer(c: Customer) { this.customers.set(c.id, clone(c)); }
  async getCustomer(id: string) { return clone(this.customers.get(id) ?? null); }
  async lockCustomer(id: string) { return this.getCustomer(id); } // tx() already runs one at a time
  async saveCustomerStatus(id: string, patch: Pick<Customer, "riskTier" | "pep"> & { frozen: Customer["frozen"] }) {
    const c = this.customers.get(id);
    if (c) this.customers.set(id, { ...c, ...clone(patch) });
  }
  async listCustomers() { return [...this.customers.values()].map(clone); }
  async addProfileChange(customerId: string, kind: ProfileChangeKind, at: Date) {
    this.profile.set(customerId, [...(this.profile.get(customerId) ?? []), { kind, at }]);
  }
  async insertTransaction(t: Transaction, result?: Result) {
    if (this.txs.some((x) => x.id === t.id)) throw new Error(`duplicate transaction ${t.id}`);
    this.txs.push({ ...clone(t), ...(result ? { decision: result.decision } : {}) });
    if (result) this.results.set(t.id, clone(result));
  }
  async setAlertOfResult(id: string, alertId: string) {
    const r = this.results.get(id);
    if (r) this.results.set(id, { ...r, alertId });
  }
  async getResult(id: string) {
    const tx = this.txs.find((t) => t.id === id);
    const result = this.results.get(id);
    return tx && result ? clone({ tx, result }) : null;
  }
  async getTransactions(ids: string[]) { return this.txs.filter((t) => ids.includes(t.id)).map(clone); }
  async context(t: Transaction, customer: Customer) { return toContext(t, customer, lookup(t, this.txs, this.profile.get(t.customerId) ?? [])); }
  async insertAlert(a: Alert) { this.alerts.set(a.id, clone(a)); }
  async updateAlert(id: string, patch: Partial<Pick<Alert, "status" | "caseId">>) {
    const a = this.alerts.get(id);
    if (a) this.alerts.set(id, { ...a, ...patch });
  }
  async extendAlert(id: string, patch: Pick<Alert, "score" | "decision" | "hits">) {
    const a = this.alerts.get(id);
    if (a) this.alerts.set(id, { ...a, ...clone(patch) });
  }
  async getAlert(id: string) { return clone(this.alerts.get(id) ?? null); }
  async listAlerts(f: { status?: Alert["status"]; customerId?: string } = {}) {
    return [...this.alerts.values()]
      .filter((a) => (!f.status || a.status === f.status) && (!f.customerId || a.customerId === f.customerId))
      .sort((a, b) => b.score - a.score || b.createdAt.getTime() - a.createdAt.getTime())
      .map(clone);
  }
  async saveCase(c: Case) { this.cases.set(c.id, clone(c)); }
  async getCase(id: string) { return clone(this.cases.get(id) ?? null); }
  async listCases(f: { status?: Case["status"] } = {}) {
    return [...this.cases.values()].filter((c) => !f.status || c.status === f.status).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime()).map(clone);
  }
  async saveScreening(s: Screening) { this.screenings.set(s.id, clone(s)); }
  async listScreenings(customerId?: string) { return [...this.screenings.values()].filter((s) => !customerId || s.customerId === customerId).map(clone); }
  async getScreening(id: string) { return clone(this.screenings.get(id) ?? null); }
  async appendAudit(e: Omit<AuditEntry, "seq" | "prevHash" | "hash">) {
    const entry = seal({ ...clone(e), seq: this.audit.length + 1, prevHash: this.audit.at(-1)?.hash ?? GENESIS });
    this.audit.push(entry);
    return clone(entry);
  }
  async auditLog(f: { entity?: string; entityId?: string } = {}) {
    return this.audit.filter((e) => (!f.entity || e.entity === f.entity) && (!f.entityId || e.entityId === f.entityId)).map(clone);
  }
}
