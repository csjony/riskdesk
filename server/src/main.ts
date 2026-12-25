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

const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) });
await migrate(pool);
const repo = PgRepo.fromPool(pool);
const watchlist = JSON.parse(readFileSync(process.env.RISKDESK_WATCHLIST ?? new URL("../data/watchlist.json", import.meta.url), "utf8")).entries as ListEntry[];
const app = buildApp(repo, new Service(repo, { watchlist }), tokens);
await app.listen({ host: process.env.HOST ?? "0.0.0.0", port: Number(process.env.PORT ?? 8080) });
