import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { GENESIS, seal, type AuditEntry } from "./audit.js";
import { HISTORY_DAYS, LAST_KNOWN, toContext, type Alert, type Case, type ProfileChangeKind, type Repo, type Result, type Screening } from "./repo.js";
import type { Customer, Transaction } from "./types.js";

// numeric comes back as a string by default; amounts here fit in a double.
pg.types.setTypeParser(1700, (v) => Number(v));
// Dates of birth stay as YYYY-MM-DD, not midnight in the server's zone.
pg.types.setTypeParser(1082, (v) => v);

type Q = pg.Pool | pg.PoolClient;
const AUDIT_LOCK = 72_007; // advisory lock key that serialises audit appends
const MIGRATE_LOCK = 72_008; // and the one that lets a single instance migrate

const toTx = (r: Record<string, any>): Transaction => ({
  id: r.id, customerId: r.customer_id, kind: r.kind, amount: r.amount, currency: r.currency, counterparty: r.counterparty,
  country: r.country, deviceId: r.device_id, ip: r.ip, status: r.status, createdAt: r.created_at,
  ...(r.base_amount === null ? {} : { baseAmount: r.base_amount }), ...(r.decision ? { decision: r.decision } : {}),
});
const toCustomer = (r: Record<string, any>): Customer => ({
  id: r.id, name: r.name, country: r.country, createdAt: r.created_at, riskTier: r.risk_tier, pep: r.pep, ...(r.dob ? { dob: r.dob } : {}),
  ...(r.frozen_at ? { frozen: { by: r.frozen_by, at: r.frozen_at } } : {}),
});
const revive = <T>(v: T): T => JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(x) ? new Date(x) : x));
const toAlert = (r: Record<string, any>): Alert => ({
  id: r.id, transactionId: r.transaction_id, customerId: r.customer_id, score: r.score, decision: r.decision, hits: r.hits,
  status: r.status, caseId: r.case_id, createdAt: r.created_at,
});
const toCase = (r: Record<string, any>): Case => ({
  id: r.id, customerId: r.customer_id, alertIds: r.alert_ids, status: r.status, priority: r.priority, assignee: r.assignee,
  openedAt: r.opened_at, dueAt: r.due_at, proposed: revive(r.proposed), closed: revive(r.closed), notes: revive(r.notes),
});
const toScreening = (r: Record<string, any>): Screening => ({
  id: r.id, customerId: r.customer_id, at: r.at, matches: r.matches, status: r.status, reviewedBy: r.reviewed_by, ...(r.note ? { note: r.note } : {}),
});
const toAudit = (r: Record<string, any>): AuditEntry => ({
  seq: Number(r.seq), at: r.at.toISOString(), actor: r.actor, action: r.action, entity: r.entity, entityId: r.entity_id,
  data: r.data, prevHash: r.prev_hash, hash: r.hash,
});

/** Runs each migration once, in order, each with its record in one transaction. Safe when several servers start together. */
export async function migrate(pool: pg.Pool, dir = new URL("../migrations/", import.meta.url)) {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [MIGRATE_LOCK]);
    await client.query("create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())");
    const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      await client.query("begin");
      try {
        await client.query(readFileSync(new URL(name, dir), "utf8"));
        await client.query("insert into schema_migrations (name) values ($1)", [name]);
        await client.query("commit");
      } catch (e) {
        await client.query("rollback");
        throw e;
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock($1)", [MIGRATE_LOCK]).catch(() => undefined);
    client.release();
  }
}

export class PgRepo implements Repo {
  constructor(private db: Q, private pool?: pg.Pool) {}

  static fromPool(pool: pg.Pool) { return new PgRepo(pool, pool); }

  async tx<T>(fn: (r: Repo) => Promise<T>): Promise<T> {
    if (!this.pool) return fn(this); // already inside a transaction
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const out = await fn(new PgRepo(client));
      await client.query("commit");
      return out;
    } catch (e) {
      // If the connection is gone, say what went wrong first, not that the rollback failed too.
      await client.query("rollback").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async upsertCustomer(c: Customer) {
    await this.db.query(
      `insert into customers (id, name, country, dob, created_at, risk_tier, pep) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (id) do update set name=excluded.name, country=excluded.country, dob=excluded.dob, risk_tier=excluded.risk_tier, pep=excluded.pep`,
      [c.id, c.name, c.country, c.dob ?? null, c.createdAt, c.riskTier, c.pep]);
  }
  async getCustomer(id: string) {
    const { rows } = await this.db.query("select * from customers where id=$1", [id]);
    return rows[0] ? toCustomer(rows[0]) : null;
  }
  async lockCustomer(id: string) {
    const { rows } = await this.db.query("select * from customers where id=$1 for update", [id]);
    return rows[0] ? toCustomer(rows[0]) : null;
  }
  async saveCustomerStatus(id: string, p: Pick<Customer, "riskTier" | "pep"> & { frozen: Customer["frozen"] }) {
    await this.db.query("update customers set risk_tier=$2, pep=$3, frozen_by=$4, frozen_at=$5 where id=$1",
      [id, p.riskTier, p.pep, p.frozen?.by ?? null, p.frozen?.at ?? null]);
  }
  async listCustomers() { return (await this.db.query("select * from customers order by id")).rows.map(toCustomer); }
  async addProfileChange(customerId: string, kind: ProfileChangeKind, at: Date) {
    await this.db.query("insert into profile_changes (customer_id, kind, at) values ($1,$2,$3)", [customerId, kind, at]);
  }
  async insertTransaction(t: Transaction, result?: Result) {
    await this.db.query(
      `insert into transactions (id, customer_id, kind, amount, currency, counterparty, country, device_id, ip, status, created_at, base_amount, decision, result)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [t.id, t.customerId, t.kind, t.amount, t.currency, t.counterparty, t.country, t.deviceId, t.ip, t.status, t.createdAt,
        t.baseAmount ?? null, result?.decision ?? null, result ? JSON.stringify(result) : null]);
  }
  async setAlertOfResult(id: string, alertId: string) {
    await this.db.query("update transactions set result = jsonb_set(result, '{alertId}', to_jsonb($2::text)) where id=$1", [id, alertId]);
  }
  async getResult(id: string) {
    const { rows } = await this.db.query("select * from transactions where id=$1 and result is not null", [id]);
    return rows[0] ? { tx: toTx(rows[0]), result: rows[0].result as Result } : null;
  }
  async getTransactions(ids: string[]) {
    return (await this.db.query("select * from transactions where id = any($1) order by created_at", [ids])).rows.map(toTx);
  }

  /** Loads only what the rules need. Everything about other customers is counted in the database, never fetched. */
  async context(t: Transaction, customer: Customer) {
    // One connection runs one query at a time, so these go in sequence.
    const mine = [t.customerId, t.createdAt, t.id];
    let history = (await this.db.query(
      `select * from transactions where customer_id=$1 and created_at <= $2 and created_at >= $2 - make_interval(days => $4) and id <> $3 order by created_at`,
      [...mine, HISTORY_DAYS])).rows;
    if (!history.length) history = (await this.db.query(
      "select * from transactions where customer_id=$1 and created_at <= $2 and id <> $3 order by created_at desc limit $4", [...mine, LAST_KNOWN])).rows.reverse();
    const device = t.deviceId ? (await this.db.query(
      `select least(min(created_at), $2) as first_seen, count(distinct customer_id) filter (where customer_id <> $4)::int + 1 as customers
       from transactions where device_id=$1 and created_at <= $2 and id <> $3`, [t.deviceId, t.createdAt, t.id, t.customerId])).rows[0] : null;
    const payee = t.counterparty ? (await this.db.query(
      `select count(distinct customer_id) filter (where customer_id <> $1)::int + 1 as fan_in,
              exists (select 1 from transactions where customer_id=$1 and counterparty=$4 and kind in ('transfer_out','withdrawal')
                      and status='completed' and coalesce(decision, 'allow')='allow' and created_at <= $2 and id <> $3) as paid_before
       from transactions where counterparty=$4 and kind in ('transfer_out','withdrawal') and created_at <= $2 and created_at >= $2 - interval '1 day' and id <> $3`,
      [...mine, t.counterparty])).rows[0] : null;
    const change = (await this.db.query("select kind, at from profile_changes where customer_id=$1 and at <= $2 order by at desc limit 1", [t.customerId, t.createdAt])).rows[0];
    return toContext(t, customer, {
      history: history.map(toTx),
      device: device && { deviceId: t.deviceId!, firstSeen: device.first_seen, customers: device.customers },
      paidBefore: payee?.paid_before ?? false,
      fanIn: payee?.fan_in ?? 0,
      lastProfileChange: change ? { kind: change.kind, at: change.at } : null,
    });
  }

  async insertAlert(a: Alert) {
    await this.db.query(
      `insert into alerts (id, transaction_id, customer_id, score, decision, hits, status, case_id, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [a.id, a.transactionId, a.customerId, a.score, a.decision, JSON.stringify(a.hits), a.status, a.caseId, a.createdAt]);
  }
  async updateAlert(id: string, p: Partial<Pick<Alert, "status" | "caseId">>) {
    await this.db.query("update alerts set status=coalesce($2, status), case_id=coalesce($3, case_id) where id=$1", [id, p.status ?? null, p.caseId ?? null]);
  }
  async extendAlert(id: string, p: Pick<Alert, "score" | "decision" | "hits">) {
    await this.db.query("update alerts set score=$2, decision=$3, hits=$4 where id=$1 and status='open'", [id, p.score, p.decision, JSON.stringify(p.hits)]);
  }
  async getAlert(id: string) {
    const { rows } = await this.db.query("select * from alerts where id=$1", [id]);
    return rows[0] ? toAlert(rows[0]) : null;
  }
  async listAlerts(f: { status?: Alert["status"]; customerId?: string } = {}) {
    const { rows } = await this.db.query(
      `select * from alerts where ($1::text is null or status=$1) and ($2::text is null or customer_id=$2) order by score desc, created_at desc limit 500`,
      [f.status ?? null, f.customerId ?? null]);
    return rows.map(toAlert);
  }
  async saveCase(c: Case) {
    await this.db.query(
      `insert into cases (id, customer_id, alert_ids, status, priority, assignee, opened_at, due_at, proposed, closed, notes)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (id) do update set status=excluded.status, assignee=excluded.assignee, proposed=excluded.proposed, closed=excluded.closed, notes=excluded.notes`,
      [c.id, c.customerId, c.alertIds, c.status, c.priority, c.assignee, c.openedAt, c.dueAt,
        c.proposed && JSON.stringify(c.proposed), c.closed && JSON.stringify(c.closed), JSON.stringify(c.notes)]);
  }
  async getCase(id: string, forUpdate = false) {
    const { rows } = await this.db.query(`select * from cases where id=$1${forUpdate ? " for update" : ""}`, [id]);
    return rows[0] ? toCase(rows[0]) : null;
  }
  async listCases(f: { status?: Case["status"] } = {}) {
    return (await this.db.query("select * from cases where ($1::text is null or status=$1) order by due_at", [f.status ?? null])).rows.map(toCase);
  }
  async saveScreening(s: Screening) {
    await this.db.query(
      `insert into screenings (id, customer_id, at, matches, status, reviewed_by, note) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (id) do update set status=excluded.status, reviewed_by=excluded.reviewed_by`,
      [s.id, s.customerId, s.at, JSON.stringify(s.matches), s.status, s.reviewedBy, s.note ?? null]);
  }
  async listScreenings(customerId?: string) {
    return (await this.db.query("select * from screenings where ($1::text is null or customer_id=$1) order by at desc", [customerId ?? null])).rows.map(toScreening);
  }
  async getScreening(id: string, forUpdate = false) {
    const { rows } = await this.db.query(`select * from screenings where id=$1${forUpdate ? " for update" : ""}`, [id]);
    return rows[0] ? toScreening(rows[0]) : null;
  }
  async appendAudit(e: Omit<AuditEntry, "seq" | "prevHash" | "hash">) {
    // The lock is held to the end of the surrounding transaction, so two appends can't
    // both chain to the same previous entry.
    await this.db.query("select pg_advisory_xact_lock($1)", [AUDIT_LOCK]);
    const { rows } = await this.db.query("select seq, hash from audit_log order by seq desc limit 1");
    const entry = seal({ ...e, seq: rows[0] ? Number(rows[0].seq) + 1 : 1, prevHash: rows[0]?.hash ?? GENESIS });
    await this.db.query(
      "insert into audit_log (seq, at, actor, action, entity, entity_id, data, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [entry.seq, entry.at, entry.actor, entry.action, entry.entity, entry.entityId, JSON.stringify(entry.data), entry.prevHash, entry.hash]);
    return entry;
  }
  async auditLog(f: { entity?: string; entityId?: string } = {}) {
    const { rows } = await this.db.query(
      "select * from audit_log where ($1::text is null or entity=$1) and ($2::text is null or entity_id=$2) order by seq", [f.entity ?? null, f.entityId ?? null]);
    return rows.map(toAudit);
  }
}
