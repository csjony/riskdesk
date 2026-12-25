// An append-only audit log where each entry carries the hash of the one before it.
// Changing or deleting any past entry breaks every hash after it, which verify() reports.

import { sha256Hex } from "./sha256.js";

export interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  action: string;
  entity: string;
  entityId: string;
  data: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export const GENESIS = "0".repeat(64);

/** JSON with sorted keys, so the same entry always hashes the same. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

export function hashEntry(e: Omit<AuditEntry, "hash">): string {
  const { seq, at, actor, action, entity, entityId, data, prevHash } = e;
  return sha256Hex(prevHash + canonical({ seq, at, actor, action, entity, entityId, data }));
}

export function seal(e: Omit<AuditEntry, "hash">): AuditEntry {
  return { ...e, hash: hashEntry(e) };
}

export function verify(entries: AuditEntry[]): { ok: true; count: number } | { ok: false; brokenAt: number; reason: string } {
  let prev = GENESIS;
  for (const [i, e] of entries.entries()) {
    if (e.seq !== i + 1) return { ok: false, brokenAt: e.seq, reason: "an entry is missing" };
    if (e.prevHash !== prev) return { ok: false, brokenAt: e.seq, reason: "it doesn't follow the entry before" };
    if (hashEntry(e) !== e.hash) return { ok: false, brokenAt: e.seq, reason: "its contents changed after it was written" };
    prev = e.hash;
  }
  return { ok: true, count: entries.length };
}
