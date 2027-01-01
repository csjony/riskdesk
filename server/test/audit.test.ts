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
  const c = chain(5);
  expect(verify(c)).toEqual({ ok: true, count: 5, head: { seq: 5, hash: c[4]!.hash } });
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

it("a head noted earlier shows that the end was cut off, or the whole log rewritten", () => {
  const all = chain(5);
  const noted = { seq: 4, hash: all[3]!.hash };
  expect(verify(all, noted)).toMatchObject({ ok: true });
  // Without the note, a shorter chain is a perfectly good chain.
  expect(verify(all.slice(0, 3))).toMatchObject({ ok: true, count: 3 });
  expect(verify(all.slice(0, 3), noted)).toEqual({ ok: false, brokenAt: 4, reason: "entries at the end are missing" });
  const forged: AuditEntry[] = [];
  for (const e of all) forged.push(seal({ ...e, actor: "someone else", prevHash: forged.at(-1)?.hash ?? GENESIS }));
  expect(verify(forged)).toMatchObject({ ok: true });
  expect(verify(forged, noted)).toMatchObject({ ok: false, brokenAt: 4 });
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
