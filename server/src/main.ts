import { readFileSync } from "node:fs";
import pg from "pg";
import { buildApp } from "./app.js";
import { parseTokens } from "./auth.js";
import { migrate, PgRepo } from "./pg-repo.js";
import type { ListEntry } from "./screening.js";
import { Service } from "./service.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const tokens = parseTokens(process.env.RISKDESK_TOKENS);
if (!tokens.length) throw new Error("RISKDESK_TOKENS is required (name:role:sha256hex, comma separated)");

// RISKDESK_RATES="USD:0.86,GBP:1.15": what one unit is worth in euros, the reporting currency.
const rates = Object.fromEntries((process.env.RISKDESK_RATES ?? "").split(",").filter(Boolean).map((s) => {
  const [code, rate] = s.trim().split(":");
  if (!/^[A-Z]{3}$/.test(code ?? "") || !(Number(rate) > 0)) throw new Error(`RISKDESK_RATES entry "${s}" must be like USD:0.86`);
  return [code, Number(rate)];
}));

const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) });
// Without a listener, one idle connection dropped by the database would end the process.
pool.on("error", (e) => console.error("idle database connection lost:", e.message));
await migrate(pool);
const repo = PgRepo.fromPool(pool);
const watchlist = JSON.parse(readFileSync(process.env.RISKDESK_WATCHLIST ?? new URL("../data/watchlist.json", import.meta.url), "utf8")).entries as ListEntry[];
const app = buildApp(repo, new Service(repo, { watchlist, rates }), tokens);
await app.listen({ host: process.env.HOST ?? "0.0.0.0", port: Number(process.env.PORT ?? 8080) });

// Finish the payments being scored before leaving.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void app.close().then(() => pool.end()));
