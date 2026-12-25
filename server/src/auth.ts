// API callers present a bearer token. The server holds only SHA-256 hashes of tokens,
// configured as RISKDESK_TOKENS="name:role:hash,..." so a leaked config can't be replayed.

import { createHash, timingSafeEqual } from "node:crypto";
import type { Actor, Role } from "./service.js";

export interface TokenEntry { name: string; role: Role | "ingest"; hash: Buffer }

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function parseTokens(spec: string | undefined): TokenEntry[] {
  if (!spec) return [];
  return spec.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    const [name, role, hash] = s.split(":");
    if (!name || !hash || !/^[0-9a-f]{64}$/.test(hash) || !["analyst", "lead", "ingest"].includes(role ?? "")) {
      throw new Error(`RISKDESK_TOKENS entry for "${name ?? "?"}" must be name:role:sha256hex with role analyst, lead or ingest`);
    }
    return { name, role: role as TokenEntry["role"], hash: Buffer.from(hash, "hex") };
  });
}

export function authenticate(tokens: TokenEntry[], header: string | undefined): (Actor | { name: string; role: "ingest" }) | null {
  const m = /^Bearer (\S+)$/.exec(header ?? "");
  if (!m) return null;
  const h = Buffer.from(hashToken(m[1]!), "hex");
  // Compare against every entry so the time taken doesn't reveal which names exist.
  let found: TokenEntry | null = null;
  for (const t of tokens) if (timingSafeEqual(t.hash, h)) found = t;
  return found ? { name: found.name, role: found.role } as Actor | { name: string; role: "ingest" } : null;
}
