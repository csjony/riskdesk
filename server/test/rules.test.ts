import { describe, expect, it } from "vitest";
import { decide, scoreTransaction } from "../src/engine.js";
import { RULES } from "../src/rules/index.js";
import { ctx, customer, min, T0, tx } from "./helpers.js";

const rule = (id: string) => RULES.find((r) => r.id === id)!;

describe("structuring", () => {
  it("flags the third deposit just under the threshold within 72 hours", () => {
    const h = [tx("deposit", 9_500, min(-3000)), tx("deposit", 9_800, min(-1500))];
    const hit = rule("structuring").evaluate(ctx(tx("deposit", 9_900, T0), h));
    expect(hit?.reason).toBe("3 deposits just under €10,000.00 in 72 hours, €29,200.00 in all.");
    expect(hit?.transactionIds).toHaveLength(3);
  });
  it("ignores deposits spread over more than 72 hours or over the threshold", () => {
    expect(rule("structuring").evaluate(ctx(tx("deposit", 9_900, T0), [tx("deposit", 9_500, min(-5000)), tx("deposit", 9_800, min(-1500))]))).toBeNull();
    expect(rule("structuring").evaluate(ctx(tx("deposit", 10_100, T0), [tx("deposit", 9_500, min(-100)), tx("deposit", 9_800, min(-50))]))).toBeNull();
  });
});

it("thresholds are in the reporting currency, whatever the payment's own", () => {
  const yen = (at: Date) => tx("deposit", 9_500, at, { currency: "JPY", baseAmount: 58.9 });
  expect(rule("structuring").evaluate(ctx(yen(T0), [yen(min(-100)), yen(min(-50))]))).toBeNull();
  const pounds = (at: Date) => tx("deposit", 8_000, at, { currency: "GBP", baseAmount: 9_200 });
  expect(rule("structuring").evaluate(ctx(pounds(T0), [pounds(min(-100)), pounds(min(-50))]))?.reason)
    .toBe("3 deposits just under €10,000.00 in 72 hours, €27,600.00 in all.");
});

describe("rapid movement", () => {
  it("flags money leaving within two hours of arriving", () => {
    const hit = rule("rapid_movement").evaluate(ctx(tx("transfer_out", 4_700, T0, { counterparty: "ACC-9" }), [tx("deposit", 5_000, min(-40))]));
    expect(hit?.details).toMatchObject({ inTotal: 5_000, outTotal: 4_700, ratio: 0.94 });
  });
  it("leaves ordinary spending alone", () => {
    expect(rule("rapid_movement").evaluate(ctx(tx("transfer_out", 900, T0), [tx("deposit", 5_000, min(-40))]))).toBeNull();
  });
});

describe("account takeover", () => {
  it("flags a payment to a new payee within a day of a password reset", () => {
    const t = tx("transfer_out", 1_800, T0, { counterparty: "ACC-NEW" });
    const hit = rule("account_takeover").evaluate(ctx(t, [tx("transfer_out", 50, min(-9000), { counterparty: "ACC-OLD" })], { lastProfileChange: { kind: "password_reset", at: min(-180) } }));
    expect(hit?.reason).toBe("€1,800.00 to a new payee 3 hours after a password reset.");
  });
  it("doesn't flag a known payee", () => {
    const t = tx("transfer_out", 1_800, T0, { counterparty: "ACC-OLD" });
    expect(rule("account_takeover").evaluate(ctx(t, [tx("transfer_out", 50, min(-9000), { counterparty: "ACC-OLD" })], { lastProfileChange: { kind: "password_reset", at: min(-180) } }))).toBeNull();
  });
});

it("card testing needs both many small charges and declines", () => {
  const charges = [1, 2, 3, 4].map((i) => tx("card_charge", 1.5, min(-i), { status: i % 2 ? "declined" : "completed" }));
  expect(rule("card_testing").evaluate(ctx(tx("card_charge", 2, T0, { status: "declined" }), charges))?.details).toEqual({ charges: 5, declined: 3, minutes: 4 });
  expect(rule("card_testing").evaluate(ctx(tx("card_charge", 2, T0), charges.map((c) => ({ ...c, status: "completed" as const }))))).toBeNull();
});

it("velocity, fan-in, shared device, high-risk country, new device and dormant spike", () => {
  const six = [1, 2, 3, 4, 5].map((i) => tx("transfer_out", 20, min(-i)));
  expect(rule("velocity").evaluate(ctx(tx("transfer_out", 20, T0), six))?.reason).toBe("6 outgoing payments in ten minutes.");
  expect(rule("mule_fan_in").evaluate(ctx(tx("transfer_out", 300, T0, { counterparty: "ACC-M" }), [], { counterpartyFanIn: 7 }))?.details).toMatchObject({ customers: 7 });
  expect(rule("shared_device").evaluate(ctx(tx("deposit", 10, T0), [], { device: { deviceId: "dX", firstSeen: min(-99999), customers: 4 } }))).not.toBeNull();
  expect(rule("high_risk_country").evaluate(ctx(tx("withdrawal", 100, T0, { country: "KP" })))).not.toBeNull();
  expect(rule("high_risk_country").evaluate(ctx(tx("withdrawal", 100, T0, { country: "DE" })))).toBeNull();
  expect(rule("new_device_high_value").evaluate(ctx(tx("transfer_out", 2_500, T0), [], { device: { deviceId: "d2", firstSeen: min(-30), customers: 1 } }))?.details).toMatchObject({ deviceAgeMinutes: 30 });
  const old = [tx("deposit", 100, min(-130000)), tx("deposit", 120, min(-125000))];
  expect(rule("dormant_spike").evaluate(ctx(tx("transfer_out", 5_000, T0), old))?.details).toMatchObject({ idleDays: 87 });
});

describe("the engine", () => {
  it("adds rule scores, lifts high-risk customers and decides", () => {
    const h = [tx("deposit", 9_500, min(-3000)), tx("deposit", 9_800, min(-1500))];
    const low = scoreTransaction(ctx(tx("deposit", 9_900, T0), h));
    expect(low).toMatchObject({ score: 60, decision: "review" });
    const high = scoreTransaction({ ...ctx(tx("deposit", 9_900, T0), h), customer: { ...customer, riskTier: "high" } });
    expect(high).toMatchObject({ score: 75, decision: "review" });
    expect(scoreTransaction(ctx(tx("deposit", 50, T0)))).toEqual({ score: 0, decision: "allow", hits: [], failedRules: [] });
  });
  it("keeps going when a rule throws, but doesn't call the payment clean", () => {
    const broken = { ...RULES[0]!, id: "broken", evaluate: () => { throw new Error("boom"); } };
    expect(scoreTransaction(ctx(tx("deposit", 50, T0)), [broken, ...RULES])).toEqual({ score: 0, decision: "review", hits: [], failedRules: ["broken"] });
    const h = [tx("deposit", 9_500, min(-3000)), tx("deposit", 9_800, min(-1500))];
    expect(scoreTransaction(ctx(tx("deposit", 9_900, T0), h), [broken, ...RULES])).toMatchObject({ score: 60, failedRules: ["broken"] });
  });
  it("thresholds", () => {
    expect([39, 40, 79, 80].map(decide)).toEqual(["allow", "review", "review", "block"]);
  });
});
