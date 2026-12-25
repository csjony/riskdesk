import { expect, it } from "vitest";
import { GENESIS, seal, verify, type AuditEntry } from "../src/audit.js";

function chain(n: number): AuditEntry[] {
  const out: AuditEntry[] = [];
  for (let i = 1; i <= n; i++) {
    out.push(seal({ seq: i, at: `2026-12-10T12:0${i}:00Z`, actor: "maya", action: "case.note", entity: "case", entityId: "C-1", data: { n: i, nested: { b: 2, a: 1 } }, prevHash: out.at(-1)?.hash ?? GENESIS }));
  }
  return out;
}

it("a sealed chain verifies", () => {
  expect(verify(chain(5))).toEqual({ ok: true, count: 5 });
});

it("editing, removing or reordering an entry is detected", () => {
  const edited = chain(5);
  edited[2] = { ...edited[2]!, data: { n: 99 } };
  expect(verify(edited)).toMatchObject({ ok: false, brokenAt: 3, reason: "its contents changed after it was written" });
  const removed = chain(5).filter((e) => e.seq !== 3);
  expect(verify(removed)).toMatchObject({ ok: false, brokenAt: 4, reason: "an entry is missing" });
  const swapped = chain(3);
  const resealed = [swapped[0]!, seal({ ...swapped[1]!, prevHash: "f".repeat(64) }), swapped[2]!];
  expect(verify(resealed)).toMatchObject({ ok: false, brokenAt: 2 });
});

it("key order in the data doesn't change the hash", () => {
  const a = seal({ seq: 1, at: "x", actor: "a", action: "b", entity: "c", entityId: "d", data: { x: 1, y: 2 }, prevHash: GENESIS });
  const b = seal({ seq: 1, at: "x", actor: "a", action: "b", entity: "c", entityId: "d", data: { y: 2, x: 1 }, prevHash: GENESIS });
  expect(a.hash).toBe(b.hash);
});

it("the plain SHA-256 matches Node's", async () => {
  const { createHash } = await import("node:crypto");
  const { sha256Hex } = await import("../src/sha256.js");
  for (const s of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "ünïcödé ✓ ".repeat(40)]) {
    expect(sha256Hex(s), JSON.stringify(s.slice(0, 10))).toBe(createHash("sha256").update(s).digest("hex"));
  }
});
