// Transaction monitoring rules. Each looks for one fraud or money-laundering pattern
// and explains a hit in a sentence. The thresholds are examples a compliance team tunes.

import type { Context, Rule, Transaction } from "../types.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const REPORTING_THRESHOLD = 10_000;
// An example list for the demo, not legal advice: a team keeps its own from FATF and regulators.
export const HIGH_RISK_COUNTRIES = new Set(["KP", "IR", "MM", "SY", "YE", "VE", "HT", "SS"]);

const within = (ctx: Context, ms: number) => ctx.history.filter((t) => ctx.tx.createdAt.getTime() - t.createdAt.getTime() <= ms);
// Thresholds and totals are in the reporting currency, so 9,500 yen isn't taken for 9,500 euros.
const value = (t: Transaction) => t.baseAmount ?? t.amount;
const sum = (ts: Transaction[]) => +ts.reduce((s, t) => s + value(t), 0).toFixed(2);
const outgoing = (t: Transaction) => t.kind === "withdrawal" || t.kind === "transfer_out";
export const REPORTING_CURRENCY = "EUR";
// One payment is written in its own currency; totals and thresholds in the reporting currency.
const money = (n: number, currency = REPORTING_CURRENCY) => n.toLocaleString("en-GB", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (code: string) => { try { return `${(regionNames.of(code) ?? code).replace(/ \(.*\)$/, "")} (${code})`; } catch { return code; } };
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2 : 0;
};

export const RULES: Rule[] = [
  {
    id: "structuring",
    name: "Deposits kept under the reporting threshold",
    description: "Three or more deposits between 80% and 100% of the 10,000 threshold within 72 hours.",
    typology: "AML: structuring (smurfing)",
    severity: "high",
    score: 60,
    evaluate(ctx) {
      const near = (t: Transaction) => t.kind === "deposit" && t.status === "completed" && value(t) >= REPORTING_THRESHOLD * 0.8 && value(t) < REPORTING_THRESHOLD;
      if (!near(ctx.tx)) return null;
      const group = [...within(ctx, 72 * HOUR).filter(near), ctx.tx];
      if (group.length < 3) return null;
      const total = sum(group);
      return {
        reason: `${group.length} deposits just under ${money(REPORTING_THRESHOLD)} in 72 hours, ${money(total)} in all.`,
        transactionIds: group.map((t) => t.id),
        details: { count: group.length, total },
      };
    },
  },
  {
    id: "rapid_movement",
    name: "Money out soon after it came in",
    description: "Outgoing payments of 80% or more of the money deposited in the previous two hours.",
    typology: "AML: pass-through or mule account",
    severity: "high",
    score: 45,
    evaluate(ctx) {
      if (!outgoing(ctx.tx) || ctx.tx.status !== "completed") return null;
      const recent = within(ctx, 2 * HOUR);
      const inbound = recent.filter((t) => (t.kind === "deposit" || t.kind === "transfer_in") && t.status === "completed");
      const inTotal = sum(inbound);
      const outTotal = sum([...recent.filter((t) => outgoing(t) && t.status === "completed"), ctx.tx]);
      if (inTotal < 1_000 || outTotal < inTotal * 0.8) return null;
      return {
        reason: `${money(outTotal)} left the account within two hours of ${money(inTotal)} arriving.`,
        transactionIds: [...inbound.map((t) => t.id), ctx.tx.id],
        details: { inTotal, outTotal, ratio: +(outTotal / inTotal).toFixed(2) },
      };
    },
  },
  {
    id: "velocity",
    name: "Unusually many transactions",
    description: "Six or more outgoing payments in ten minutes, or fifteen transactions of any kind in an hour.",
    typology: "Fraud: account takeover or bot activity",
    severity: "medium",
    score: 40,
    evaluate(ctx) {
      const tenMinOut = [...within(ctx, 10 * MIN).filter(outgoing), ...(outgoing(ctx.tx) ? [ctx.tx] : [])];
      const hour = [...within(ctx, HOUR), ctx.tx];
      if (tenMinOut.length < 6 && hour.length < 15) return null;
      const set = tenMinOut.length >= 6 ? tenMinOut : hour;
      return {
        reason: tenMinOut.length >= 6 ? `${tenMinOut.length} outgoing payments in ten minutes.` : `${hour.length} transactions in an hour.`,
        transactionIds: set.map((t) => t.id),
        details: { outgoing10m: tenMinOut.length, total1h: hour.length },
      };
    },
  },
  {
    id: "new_device_high_value",
    name: "Large payment from a new device",
    description: "An outgoing payment of 2,000 or more from a device first seen less than 24 hours ago.",
    typology: "Fraud: account takeover",
    severity: "medium",
    score: 35,
    evaluate(ctx) {
      const d = ctx.device;
      if (!outgoing(ctx.tx) || value(ctx.tx) < 2_000 || !d) return null;
      const age = ctx.tx.createdAt.getTime() - d.firstSeen.getTime();
      if (age > DAY) return null;
      return {
        reason: `${money(ctx.tx.amount, ctx.tx.currency)} sent from a device first seen ${Math.max(1, Math.round(age / MIN))} minutes earlier.`,
        transactionIds: [ctx.tx.id],
        details: { deviceId: d.deviceId, deviceAgeMinutes: Math.round(age / MIN) },
      };
    },
  },
  {
    id: "account_takeover",
    name: "Profile changed, then money sent to someone new",
    description: "A password, email or phone change in the last 24 hours, then a payment of 500 or more to a counterparty never paid before.",
    typology: "Fraud: account takeover",
    severity: "high",
    score: 55,
    evaluate(ctx) {
      const change = ctx.lastProfileChange;
      if (!outgoing(ctx.tx) || value(ctx.tx) < 500 || !change || !ctx.tx.counterparty) return null;
      if (ctx.tx.createdAt.getTime() - change.at.getTime() > DAY || ctx.knownCounterparties.has(ctx.tx.counterparty)) return null;
      const hours = Math.max(1, Math.round((ctx.tx.createdAt.getTime() - change.at.getTime()) / HOUR));
      return {
        reason: `${money(ctx.tx.amount, ctx.tx.currency)} to a new payee ${hours} hour${hours === 1 ? "" : "s"} after a ${change.kind.replace("_", " ")}.`,
        transactionIds: [ctx.tx.id],
        details: { change: change.kind, counterparty: ctx.tx.counterparty },
      };
    },
  },
  {
    id: "high_risk_country",
    name: "Payment to a high-risk jurisdiction",
    description: "An outgoing payment to a country on the team's high-risk list.",
    typology: "AML and sanctions: high-risk jurisdiction",
    severity: "medium",
    score: 30,
    evaluate(ctx) {
      if (!outgoing(ctx.tx) || !ctx.tx.country || !HIGH_RISK_COUNTRIES.has(ctx.tx.country)) return null;
      return { reason: `${money(ctx.tx.amount, ctx.tx.currency)} sent to an account in ${countryName(ctx.tx.country)}, on the high-risk list.`, transactionIds: [ctx.tx.id], details: { country: ctx.tx.country } };
    },
  },
  {
    id: "mule_fan_in",
    name: "Many customers paying the same account",
    description: "Five or more different customers paid this counterparty in the last 24 hours.",
    typology: "AML and fraud: money mule collection account",
    severity: "high",
    score: 40,
    evaluate(ctx) {
      if (!outgoing(ctx.tx) || !ctx.tx.counterparty || ctx.counterpartyFanIn < 5) return null;
      return {
        reason: `${ctx.counterpartyFanIn} different customers paid ${ctx.tx.counterparty} in 24 hours.`,
        transactionIds: [ctx.tx.id],
        details: { counterparty: ctx.tx.counterparty, customers: ctx.counterpartyFanIn },
      };
    },
  },
  {
    id: "card_testing",
    name: "Small card charges, many declined",
    description: "Five or more card charges under 5.00 in fifteen minutes, three or more of them declined.",
    typology: "Fraud: card testing",
    severity: "high",
    score: 50,
    evaluate(ctx) {
      const small = (t: Transaction) => t.kind === "card_charge" && value(t) < 5;
      if (!small(ctx.tx)) return null;
      const group = [...within(ctx, 15 * MIN).filter(small), ctx.tx];
      const declined = group.filter((t) => t.status === "declined").length;
      if (group.length < 5 || declined < 3) return null;
      const times = group.map((t) => t.createdAt.getTime());
      const span = Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / MIN));
      return {
        reason: `${group.length} card charges under ${money(5)} within ${span} minute${span === 1 ? "" : "s"}, ${declined} declined.`,
        transactionIds: group.map((t) => t.id),
        details: { charges: group.length, declined, minutes: span },
      };
    },
  },
  {
    id: "shared_device",
    name: "Device shared across accounts",
    description: "The device has been used by three or more customers.",
    typology: "Abuse: multi-accounting or synthetic identities",
    severity: "medium",
    score: 25,
    evaluate(ctx) {
      if (!ctx.device || ctx.device.customers < 3) return null;
      return { reason: `This device has been used by ${ctx.device.customers} different customers.`, transactionIds: [ctx.tx.id], details: { deviceId: ctx.device.deviceId, customers: ctx.device.customers } };
    },
  },
  {
    id: "dormant_spike",
    name: "Dormant account, then a large payment",
    description: "No activity for 60 days, then a payment over ten times the customer's median.",
    typology: "AML: dormant account reactivation",
    severity: "medium",
    score: 40,
    evaluate(ctx) {
      if (!ctx.history.length) return null;
      const last = ctx.history.reduce((a, t) => (t.createdAt > a ? t.createdAt : a), new Date(0));
      const idleDays = (ctx.tx.createdAt.getTime() - last.getTime()) / DAY;
      const med = median(ctx.history.map(value));
      if (idleDays < 60 || med <= 0 || value(ctx.tx) < med * 10) return null;
      return { reason: `First activity in ${Math.round(idleDays)} days, ${Math.round(value(ctx.tx) / med)} times the usual amount.`, transactionIds: [ctx.tx.id], details: { idleDays: Math.round(idleDays), median: med } };
    },
  },
];
