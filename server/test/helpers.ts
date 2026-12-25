import type { Context, Customer, Transaction, TxKind } from "../src/types.js";

export const T0 = new Date("2026-12-10T12:00:00Z");
export const min = (n: number) => new Date(T0.getTime() + n * 60_000);
let n = 0;

export function tx(kind: TxKind, amount: number, at: Date, extra: Partial<Transaction> = {}): Transaction {
  return { id: `t${++n}`, customerId: "c1", kind, amount, currency: "EUR", counterparty: null, country: null,
    deviceId: "d1", ip: null, status: "completed", createdAt: at, ...extra };
}

export const customer: Customer = { id: "c1", name: "Ana Ruiz", country: "ES", createdAt: new Date("2025-01-01"), riskTier: "low", pep: false };

export function ctx(t: Transaction, history: Transaction[] = [], extra: Partial<Context> = {}): Context {
  return { tx: t, customer, history, device: { deviceId: "d1", firstSeen: new Date("2025-01-01"), customers: 1 },
    knownCounterparties: new Set(history.map((h) => h.counterparty).filter((c): c is string => !!c)),
    counterpartyFanIn: 1, lastProfileChange: null, ...extra };
}
