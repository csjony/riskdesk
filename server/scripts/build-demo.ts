// Builds the demo console's data: made-up customers and four weeks of transactions with
// fraud and money-laundering patterns planted in ordinary activity, run through the real
// rules and workflow, with every span recorded. Run: npm run demo -- ../web/public/demo.json

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import list from "../data/watchlist.json" with { type: "json" };
import { MemoryRepo } from "../src/memory-repo.js";
import { RULES } from "../src/rules/index.js";
import type { ListEntry } from "../src/screening.js";
import { Service, type Actor } from "../src/service.js";
import type { Customer, Transaction, TxKind } from "../src/types.js";
import type { Case } from "../src/repo.js";

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
trace.setGlobalTracerProvider(provider);

// A seeded generator, so every build produces the same data.
let seed = 20261214;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
const between = (a: number, b: number) => a + rnd() * (b - a);
const cents = (n: number) => Math.round(n * 100) / 100;

const ASOF = new Date("2026-12-28T17:00:00Z");
const START = new Date("2026-12-01T00:00:00Z");
const at = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 11, day, hour, minute));

const FIRST = ["Ana", "Ben", "Chiara", "Daniel", "Elif", "Farah", "Gustav", "Hana", "Ivo", "Jonas", "Kira", "Luca", "Mira", "Nils", "Oona", "Pavel", "Quinn", "Rosa", "Stefan", "Tara", "Uma", "Viktor", "Wren", "Ximena", "Yusuf", "Zoe"];
const LAST = ["Abara", "Brandt", "Castell", "Dimas", "Eklund", "Ferrante", "Gallo", "Halloran", "Ishikawa", "Jansen", "Kowal", "Lindgren", "Moreau", "Novak", "Ortega", "Petrov", "Quist", "Rinaldi", "Sato", "Tamm", "Urquhart", "Varga", "Weiss", "Yilmaz", "Zeller"];
const COUNTRIES = ["DE", "NL", "FR", "ES", "IE", "SE", "PL", "PT", "IT", "AT"];

const customers: Customer[] = [];
const add = (c: Partial<Customer> & { id: string; name: string }) => {
  const full: Customer = { country: "DE", createdAt: new Date("2024-03-01"), riskTier: "low", pep: false, ...c };
  customers.push(full);
  return full;
};
const used = new Set<string>();
for (let i = 1; i <= 70; i++) {
  let name = "";
  do name = `${pick(FIRST)} ${pick(LAST)}`; while (used.has(name));
  used.add(name);
  add({ id: `C${String(i).padStart(4, "0")}`, name, country: pick(COUNTRIES), riskTier: rnd() < 0.1 ? "medium" : "low",
    createdAt: new Date(Date.UTC(2023 + Math.floor(rnd() * 3), Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 27))) });
}
// The people in the planted patterns.
const tomas = add({ id: "C0101", name: "Tomas Lindqvist", country: "SE" });
const mule = add({ id: "C0102", name: "Rio Castell", country: "ES", createdAt: new Date("2026-11-20"), riskTier: "medium" });
const ines = add({ id: "C0103", name: "Ines Ferrante", country: "IT" });
const cardTester = add({ id: "C0104", name: "Kai Moreau", country: "FR", createdAt: new Date("2026-12-09") });
const ring = ["C0105", "C0106", "C0107", "C0108"].map((id, i) => add({ id, name: ["Lena Varga", "Mo Varga", "Lev Tamm", "Ada Quist"][i]!, country: "PL", createdAt: new Date("2026-12-02") }));
const hrc = add({ id: "C0109", name: "Darius Eklund", country: "AT", riskTier: "high" });
const dormant = add({ id: "C0110", name: "Greta Halloran", country: "IE", createdAt: new Date("2022-05-01") });
const burst = add({ id: "C0111", name: "Nico Sato", country: "NL" });
const evgenia = add({ id: "C0112", name: "Evgenia Oriol", dob: "1985-01-30", country: "LV" });
const camille = add({ id: "C0113", name: "Camille Renard", dob: "1969-05-18", country: "FR" });
const rafael = add({ id: "C0114", name: "Rafael Ondra", dob: "1991-06-12", country: "SK" });
const kestrel = add({ id: "C0115", name: "Kestrel Maritime Ltd", country: "AE", riskTier: "medium" });
const victims = customers.slice(10, 16);

const txs: Transaction[] = [];
let txn = 0;
const t = (c: Customer, kind: TxKind, amount: number, when: Date, extra: Partial<Transaction> = {}) => {
  const x: Transaction = { id: `TX${String(++txn).padStart(5, "0")}`, customerId: c.id, kind, amount: cents(amount), currency: "EUR", counterparty: null,
    country: null, deviceId: `dev-${c.id}`, ip: null, status: "completed", createdAt: when, ...extra };
  txs.push(x);
  return x;
};

// Ordinary activity: salary in, card spending, rent and a few transfers to the same payees,
// only from the day each customer joined (the random draws still happen, so the story stays the same).
const ordinary = (c: Customer, kind: TxKind, amount: number, when: Date, extra: Partial<Transaction> = {}) => {
  if (when >= c.createdAt) t(c, kind, amount, when, extra);
};
for (const c of customers) {
  if (c === dormant || c === kestrel) continue;
  const salary = between(2_200, 5_800);
  const payees = [`ACC-${c.id}-rent`, `ACC-${c.id}-p1`, `ACC-${c.id}-p2`];
  for (const month of [8, 9, 10, 11]) {
    const day = month === 11 ? 1 : 28;
    ordinary(c, "deposit", salary, new Date(Date.UTC(2026, month === 11 ? 11 : month, day, 7)), { counterparty: "EMPLOYER" });
    ordinary(c, "transfer_out", salary * 0.32, new Date(Date.UTC(2026, month === 11 ? 11 : month, day + (month === 11 ? 1 : 0), 9)), { counterparty: payees[0]! });
  }
  for (let d = 1; d <= 14; d++) {
    const n = Math.floor(between(0, 3));
    for (let k = 0; k < n; k++) ordinary(c, "card_charge", between(4, 120), at(d, 8 + Math.floor(rnd() * 13), Math.floor(rnd() * 60)), { counterparty: `MERCHANT-${Math.floor(rnd() * 40)}` });
    if (rnd() < 0.12) ordinary(c, "transfer_out", between(20, 400), at(d, 18, Math.floor(rnd() * 60)), { counterparty: pick(payees.slice(1)) });
  }
}
for (const m of [9, 10]) t(kestrel, "deposit", between(30_000, 60_000), new Date(Date.UTC(2026, m, 5, 10)), { counterparty: "CLIENT-SHIPPING" });

// 1. Structuring: four cash deposits just under 10,000 over two days.
[[3, 10, 9_400], [3, 15, 9_650], [4, 11, 9_800], [4, 16, 9_900]].forEach(([d, h, a]) => t(tomas, "deposit", a!, at(d!, h!, 12), { counterparty: "CASH-BRANCH" }));
// 2. A pass-through account: money in from strangers, out within the hour, to a high-risk country.
t(mule, "transfer_in", 6_200, at(5, 13, 2), { counterparty: "ACC-UNKNOWN-1" });
t(mule, "transfer_out", 5_900, at(5, 13, 48), { counterparty: "ACC-OFFSHORE-3", country: "AE" });
t(mule, "transfer_in", 4_800, at(9, 20, 10), { counterparty: "ACC-UNKNOWN-2" });
t(mule, "withdrawal", 4_600, at(9, 21, 5), { counterparty: "ACC-OFFSHORE-3", country: "VE" });
// 3. Scam victims all paying the same collection account on one day.
victims.forEach((v, i) => t(v, "transfer_out", between(350, 950), at(8, 9 + i, 20), { counterparty: "ACC-7731" }));
// 4. Account takeover: password reset at night, then a new device pays a new payee.
const ato = { kind: "password_reset" as const, at: at(10, 1, 14) };
t(ines, "transfer_out", 2_400, at(10, 3, 2), { counterparty: "ACC-NEW-5521", deviceId: "dev-unknown-88", ip: "203.0.113.77" });
// 5. Card testing on a week-old account.
for (let k = 0; k < 7; k++) t(cardTester, "card_charge", between(0.5, 3), at(11, 2, 10 + k), { counterparty: "MERCHANT-DONATE", status: k % 3 === 2 ? "completed" : "declined" });
// 6. One phone behind four new accounts, one of them paying a high-risk country.
ring.forEach((c, i) => t(c, "deposit", 50 + i * 10, at(6, 12, i * 7), { deviceId: "dev-shared-1" }));
t(ring[3]!, "transfer_out", 1_900, at(6, 12, 40), { deviceId: "dev-shared-1", counterparty: "ACC-IR-02", country: "IR" });
// 7. A high-risk customer paying a high-risk jurisdiction.
t(hrc, "transfer_out", 3_100, at(12, 10, 30), { counterparty: "ACC-MM-77", country: "MM" });
// 8. Dormant since September, then a large payment.
t(dormant, "deposit", 150, new Date("2026-09-20T10:00:00Z"));
t(dormant, "card_charge", 90, new Date("2026-09-22T10:00:00Z"));
t(dormant, "transfer_out", 8_000, at(13, 15, 5), { counterparty: "ACC-CAR-DEALER" });
// 9. Eight transfers in eight minutes.
for (let k = 0; k < 8; k++) t(burst, "transfer_out", between(40, 90), at(14, 9, k), { counterparty: `ACC-${burst.id}-p1` });

// The second fortnight: ordinary activity goes on, and a new set of patterns lands in the queue.
// (Drawn after everything above, so the first fortnight's story stays exactly as it was.)
const sofia = add({ id: "C0116", name: "Sofia Marchetti", country: "IT", createdAt: new Date("2025-04-11") });
const jonah = add({ id: "C0117", name: "Jonah Weller", country: "DE", createdAt: new Date("2024-09-02") });
const marek = add({ id: "C0118", name: "Marek Dvorak", country: "CZ", createdAt: new Date("2026-12-18"), riskTier: "medium" });
const lior = add({ id: "C0119", name: "Lior Benami", country: "BE", createdAt: new Date("2026-12-25") });
const hanne = add({ id: "C0120", name: "Hanne Sorensen", country: "DK", createdAt: new Date("2025-01-20") });
const brendan = add({ id: "C0121", name: "Brendan Kehoe", country: "IE", createdAt: new Date("2021-03-15") });
const selim = add({ id: "C0122", name: "Selim Aydin", country: "AT", riskTier: "high", createdAt: new Date("2024-06-30") });
const pair = ["C0123", "C0124", "C0125"].map((id, i) => add({ id, name: ["Toma Rusu", "Ilie Rusu", "Dana Pop"][i]!, country: "RO", createdAt: new Date("2026-12-19") }));
for (const c of [...customers.slice(0, 101), sofia, jonah, hanne, selim]) {
  // Brendan's account is the quiet one (15), so his draws happen but nothing is recorded.
  const record = c === brendan ? () => {} : ordinary;
  for (let d = 15; d <= 28; d++) {
    const n = Math.floor(between(0, 3));
    for (let k = 0; k < n; k++) record(c, "card_charge", between(4, 120), at(d, 8 + Math.floor(rnd() * 13), Math.floor(rnd() * 60)), { counterparty: `MERCHANT-${Math.floor(rnd() * 40)}` });
    if (rnd() < 0.12) record(c, "transfer_out", between(20, 400), at(d, 18, Math.floor(rnd() * 60)), { counterparty: `ACC-${c.id}-p1` });
  }
}
for (const c of [sofia, jonah, hanne, selim]) for (const month of [8, 9, 10, 11]) {
  const salary = 3_100;
  ordinary(c, "deposit", salary, new Date(Date.UTC(2026, month, month === 11 ? 1 : 28, 7)), { counterparty: "EMPLOYER" });
}
// 10. Structuring again: five cash deposits under 10,000 across three branches.
[[20, 10, 9_300], [20, 16, 9_750], [21, 11, 9_600], [21, 15, 9_850], [22, 12, 9_450]].forEach(([d, h, a]) => t(sofia, "deposit", a!, at(d!, h!, 5), { counterparty: "CASH-BRANCH" }));
// 11. Account takeover: a password reset at night, then a new device sends 3,600 to a new payee.
const ato2 = { kind: "password_reset" as const, at: at(27, 2, 10) };
t(jonah, "transfer_out", 3_600, at(27, 3, 31), { counterparty: "ACC-NEW-9032", deviceId: "dev-unknown-41", ip: "198.51.100.23" });
// 12. A ten-day-old account passing money straight through to a high-risk country.
t(marek, "transfer_in", 7_400, at(24, 14, 5), { counterparty: "ACC-UNKNOWN-7" });
t(marek, "transfer_out", 7_100, at(24, 14, 44), { counterparty: "ACC-OFFSHORE-9", country: "SY" });
// 13. Card testing on a new account.
for (let k = 0; k < 8; k++) t(lior, "card_charge", between(0.5, 2.5), at(26, 23, 40 + k), { counterparty: "MERCHANT-GIFTCARD", status: k % 4 === 3 ? "completed" : "declined" });
// 14. Nine transfers in nine minutes.
for (let k = 0; k < 9; k++) t(hanne, "transfer_out", between(30, 70), at(28, 13, 10 + k), { counterparty: `ACC-${hanne.id}-p1` });
// 15. Quiet since August, then 12,000 out.
t(brendan, "deposit", 220, new Date("2026-08-12T10:00:00Z"));
t(brendan, "card_charge", 140, new Date("2026-08-14T10:00:00Z"));
t(brendan, "transfer_out", 12_000, at(22, 11, 40), { counterparty: "ACC-NEW-3310" });
// 16. A high-risk customer paying a sanctioned country.
t(selim, "transfer_out", 2_750, at(26, 9, 15), { counterparty: "ACC-SY-14", country: "SY" });
// 17. Six customers paying one new account in a day.
customers.slice(20, 26).forEach((v, i) => t(v, "transfer_out", between(280, 900), at(23, 9 + i, 35), { counterparty: "ACC-4410" }));
// 18. Three new accounts on one phone, one moving money out to a high-risk country.
pair.forEach((c, i) => t(c, "deposit", 80 + i * 15, at(25, 16, i * 9), { deviceId: "dev-shared-7" }));
t(pair[2]!, "transfer_out", 2_300, at(25, 17, 2), { deviceId: "dev-shared-7", counterparty: "ACC-YE-09", country: "YE" });

txs.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

let clock = ASOF;
let ids = 0;
const repo = new MemoryRepo();
const svc = new Service(repo, { now: () => clock, id: (p) => `${p}-${String(++ids).padStart(4, "0")}`, watchlist: list.entries as ListEntry[] });

for (const c of customers) await repo.upsertCustomer(c);
await repo.addProfileChange(ines.id, ato.kind, ato.at);
await repo.addProfileChange(jonah.id, ato2.kind, ato2.at);

// Everything below happens on one timeline, so the audit log is in time order the way a real one would be:
// screening at onboarding, every transaction as it arrives, and the team working cases in between.
const timeline: { at: Date; run: () => Promise<unknown> }[] = [];
const on = (when: Date, run: () => Promise<unknown>) => timeline.push({ at: when, run: async () => { clock = when; await run(); } });

// Screening at onboarding (dated to the customer's creation, or Dec 1 for older customers).
for (const c of customers) { const when = c.createdAt > START ? c.createdAt : START; on(when, () => svc.screenCustomer(c, "system", when)); }

const traces: Record<string, unknown[]> = {};
const latencies: number[] = [];
const decisions = { allow: 0, review: 0, block: 0 };
for (const x of txs) if (x.createdAt < START) await repo.insertTransaction(x); // history before the window
for (const x of txs.filter((t) => t.createdAt >= START)) on(x.createdAt, async () => {
  exporter.reset();
  const r = await svc.ingest(x);
  decisions[r.decision]++;
  await provider.forceFlush();
  const root = exporter.getFinishedSpans().find((s) => s.name === "ingest transaction");
  if (root) latencies.push(+(root.duration[0] * 1e3 + root.duration[1] / 1e6).toFixed(3));
  if (r.alertId) {
    const spans = exporter.getFinishedSpans();
    const t0 = Math.min(...spans.map((s) => s.startTime[0] * 1e3 + s.startTime[1] / 1e6));
    const list = spans.map((s) => ({
      name: s.name, spanId: s.spanContext().spanId, parentId: s.parentSpanContext?.spanId ?? null, traceId: s.spanContext().traceId,
      startMs: +(s.startTime[0] * 1e3 + s.startTime[1] / 1e6 - t0).toFixed(3), durationMs: +(s.duration[0] * 1e3 + s.duration[1] / 1e6).toFixed(3),
      attributes: s.attributes, error: s.status.code === 2,
    }));
    // The clock's start times are coarser than the durations, and everything in a scoring runs one step after
    // another, so each span is placed where the sibling before it ended (the first one where its parent starts).
    const byParent = new Map<string | null, typeof list>();
    for (const s of list) byParent.set(s.parentId, [...(byParent.get(s.parentId) ?? []), s]);
    const place = (parent: string | null, from: number) => {
      let at = from;
      for (const s of (byParent.get(parent) ?? []).sort((a, b) => a.startMs - b.startMs)) {
        s.startMs = +at.toFixed(3);
        at = s.startMs + s.durationMs;
        place(s.spanId, s.startMs);
      }
    };
    place(null, 0);
    traces[r.alertId] = list.sort((a, b) => a.startMs - b.startMs);
  }
});

// A team working the queue.
const maya: Actor = { name: "Maya Okafor", role: "analyst" };
const dev: Actor = { name: "Dev Ahn", role: "analyst" };
const ola: Actor = { name: "Ola Berg", role: "lead" };
const sam: Actor = { name: "Sam Reyes", role: "lead" };
const alertIds = async (c: Customer) => (await repo.listAlerts({ customerId: c.id })).map((a) => a.id);
const C: Record<string, Case> = {};
const open = (key: string, when: Date, c: Customer, by: Actor) => on(when, async () => { C[key] = await svc.openCase(await alertIds(c), by); });
const step = (when: Date, fn: () => Promise<unknown>) => on(when, fn);

open("T", at(5, 9), tomas, maya);
step(at(5, 9, 40), () => svc.addNote(C.T!.id, maya, "Four cash deposits at two branches in two days, 38,750 in all. No business on file that takes cash."));
step(at(5, 11), () => svc.propose(C.T!.id, maya, "report_filed", "Deposits sit just under the threshold, a structuring pattern; suspicious activity report drafted."));
step(at(5, 14), () => svc.decide(C.T!.id, ola, false, "Add the branch CCTV request reference before we file."));
step(at(6, 10), () => svc.addNote(C.T!.id, maya, "CCTV requested from both branches, reference added to the file."));
step(at(6, 10, 20), () => svc.propose(C.T!.id, maya, "report_filed", "Structuring pattern with branch evidence requested; report filed."));
step(at(6, 15), () => svc.decide(C.T!.id, ola, true));

open("M", at(9, 22), mule, dev);
step(at(10, 9), () => svc.addNote(C.M!.id, dev, "Account opened Nov 20. Twice now, money from unknown senders left within the hour for accounts abroad."));
step(at(10, 9, 30), () => svc.assign(C.M!.id, dev, maya.name));
step(at(11, 16), () => svc.addNote(C.M!.id, maya, "Both senders are unknown to us; the receiving bank in the UAE confirmed the account was opened a week before the first payment."));
step(at(12, 10), () => svc.propose(C.M!.id, maya, "report_filed", "Pass-through pattern twice in five days to offshore accounts; account frozen and report filed."));
step(at(12, 15), () => svc.decide(C.M!.id, ola, true));

open("I", at(10, 7), ines, maya);
step(at(10, 7, 25), () => svc.addNote(C.I!.id, maya, "Called the customer: she didn't reset her password or make the payment. Card blocked, recall requested."));
step(at(10, 8), () => svc.propose(C.I!.id, maya, "fraud_confirmed", "Customer confirms she didn't make the payment; account takeover."));
step(at(10, 9), () => svc.decide(C.I!.id, sam, true));

open("K", at(11, 8), cardTester, dev);
step(at(11, 8, 30), () => svc.addNote(C.K!.id, dev, "Seven charges to a donation page within six minutes, five declined. Classic card testing on a two-day-old account."));
step(at(11, 9), () => svc.propose(C.K!.id, dev, "fraud_confirmed", "Card testing pattern; close the account and report the cards."));
step(at(11, 14), () => svc.decide(C.K!.id, sam, true));

open("D", at(14, 8), dormant, maya);
step(at(14, 9), () => svc.addNote(C.D!.id, maya, "Customer sent the car purchase invoice, matches the payee and amount."));
step(at(14, 9, 10), () => svc.propose(C.D!.id, maya, "false_positive", "Documented car purchase from a dealer."));
step(at(14, 10), () => svc.decide(C.D!.id, sam, true));

open("S", at(26, 10), sofia, dev);
step(at(26, 10, 30), () => svc.addNote(C.S!.id, dev, "Five cash deposits in three days at three branches, 47,950 in all. Asked the customer for the source of funds."));
step(at(28, 11), () => svc.addNote(C.S!.id, dev, "No reply after two days, and no business on file that takes cash."));
step(at(28, 11, 20), () => svc.propose(C.S!.id, dev, "report_filed", "Deposits kept just under the threshold across three branches; suspicious activity report drafted."));
open("J", at(27, 7, 50), jonah, maya);
step(at(27, 8, 5), () => svc.addNote(C.J!.id, maya, "Payment held. Left a voicemail and sent an in-app message asking the customer to confirm the password reset."));

// Screening reviews.
const sOf = async (c: Customer) => (await repo.listScreenings()).find((x) => x.customerId === c.id)!;
step(at(2, 10), async () => svc.reviewScreening((await sOf(camille)).id, ola, "confirmed", "Same person as the listed former deputy minister; enhanced due diligence started."));
step(at(2, 11), async () => svc.reviewScreening((await sOf(rafael)).id, sam, "dismissed", "Different date of birth (1991 against 1974) and nationality; not the listed person."));

// Run it all in time order (a stable sort keeps same-time events in the order they were written).
timeline.sort((a, b) => a.at.getTime() - b.at.getTime());
for (const e of timeline) await e.run();
const auditTimes = repo.audit.map((e) => e.at);
if (auditTimes.some((t, i) => i > 0 && t < auditTimes[i - 1]!)) throw new Error("audit log out of time order");
void evgenia; void kestrel;

const out = {
  note: "Made-up customers, transactions and watchlist, generated by scripts/build-demo.ts.",
  asOf: ASOF,
  customers: [...repo.customers.values()],
  transactions: repo.txs,
  profileChanges: [...repo.profile.entries()].map(([customerId, v]) => v.map((p) => ({ customerId, ...p }))).flat(),
  alerts: [...repo.alerts.values()],
  cases: [...repo.cases.values()],
  screenings: [...repo.screenings.values()],
  audit: repo.audit,
  traces,
  latencies,
  decisions,
  rules: RULES.map(({ evaluate: _e, ...r }) => ({ ...r, hits: [...repo.alerts.values()].filter((a) => a.hits.some((h) => h.ruleId === r.id)).length })),
  watchlist: list.entries,
};
const file = process.argv[2] ?? "demo.json";
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(out));
const a = out.alerts;
console.log(`${out.transactions.length} transactions, ${a.length} alerts (${a.filter((x) => x.decision === "block").length} block), ${out.cases.length} cases, ` +
  `${out.screenings.filter((s) => s.status !== "clear").length} screening matches, ${out.audit.length} audit entries -> ${file}`);
for (const x of a) console.log(" ", x.id, x.customerId, x.score, x.decision, x.hits.map((h) => h.ruleId).join(","));
console.log(" audit:", JSON.stringify(await svc.verifyAudit()));
