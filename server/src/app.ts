import Fastify, { type FastifyRequest } from "fastify";
import { z } from "zod";
import { authenticate, type TokenEntry } from "./auth.js";
import { RULES } from "./rules/index.js";
import type { Repo } from "./repo.js";
import { Conflict, Forbidden, NotFound, Service, type Actor } from "./service.js";

const TxBody = z.object({
  id: z.string().min(1).max(64),
  customerId: z.string().min(1),
  kind: z.enum(["deposit", "withdrawal", "transfer_out", "transfer_in", "card_charge"]),
  amount: z.number().positive().max(1e10).multipleOf(0.01),
  currency: z.string().regex(/^[A-Z]{3}$/),
  counterparty: z.string().max(64).nullable().default(null),
  country: z.string().regex(/^[A-Z]{2}$/).nullable().default(null),
  deviceId: z.string().max(128).nullable().default(null),
  ip: z.union([z.ipv4(), z.ipv6()]).nullable().default(null),
  status: z.enum(["completed", "declined"]).default("completed"),
  createdAt: z.coerce.date().default(() => new Date()),
});
const Disposition = z.enum(["false_positive", "fraud_confirmed", "report_filed", "customer_contacted"]);

type Who = Actor | { name: string; role: "ingest" };
declare module "fastify" { interface FastifyRequest { who: Who | null } }

export function buildApp(repo: Repo, svc: Service, tokens: TokenEntry[]) {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info", redact: ["req.headers.authorization"] } });

  app.decorateRequest("who", null);
  app.addHook("onRequest", async (req, reply) => {
    if (req.url === "/healthz") return;
    req.who = authenticate(tokens, req.headers.authorization);
    if (!req.who) return reply.code(401).send({ error: "missing or unknown token" });
  });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "invalid request", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    if (err instanceof Forbidden || err instanceof NotFound || err instanceof Conflict) return reply.code(err.status).send({ error: err.message });
    app.log.error(err);
    return reply.code(500).send({ error: "internal error" });
  });

  const reviewer = (req: FastifyRequest): Actor => {
    if (req.who?.role !== "analyst" && req.who?.role !== "lead") throw new Forbidden("an analyst or lead token is needed");
    return req.who;
  };

  app.get("/healthz", async () => ({ ok: true }));

  // Called by the payments system for every transaction; answers allow, review or block.
  app.post("/v1/transactions", async (req, reply) => {
    if (req.who?.role !== "ingest") throw new Forbidden("an ingest token is needed");
    const t = TxBody.parse(req.body);
    const r = await svc.ingest(t);
    return reply.code(201).send({ decision: r.decision, score: r.score, alertId: r.alertId, rules: r.hits.map((h) => ({ id: h.ruleId, reason: h.reason })) });
  });

  app.get("/v1/alerts", async (req) => {
    reviewer(req);
    const q = z.object({ status: z.enum(["open", "in_case", "closed"]).optional(), customerId: z.string().optional() }).parse(req.query);
    return repo.listAlerts(q);
  });
  app.get("/v1/alerts/:id", async (req) => {
    reviewer(req);
    const a = await repo.getAlert((req.params as { id: string }).id);
    if (!a) throw new NotFound("no such alert");
    return { ...a, transactions: await repo.getTransactions([...new Set(a.hits.flatMap((h) => h.transactionIds))]) };
  });

  app.get("/v1/cases", async (req) => {
    reviewer(req);
    return repo.listCases(z.object({ status: z.enum(["open", "pending_approval", "closed"]).optional() }).parse(req.query));
  });
  app.post("/v1/cases", async (req, reply) => {
    const b = z.object({ alertIds: z.array(z.string()).min(1).max(50) }).parse(req.body);
    return reply.code(201).send(await svc.openCase(b.alertIds, reviewer(req)));
  });
  app.post("/v1/cases/:id/notes", async (req) => svc.addNote((req.params as { id: string }).id, reviewer(req), z.object({ text: z.string().min(1).max(4000) }).parse(req.body).text));
  app.post("/v1/cases/:id/assign", async (req) => svc.assign((req.params as { id: string }).id, reviewer(req), z.object({ to: z.string().min(1) }).parse(req.body).to));
  app.post("/v1/cases/:id/propose", async (req) => {
    const b = z.object({ disposition: Disposition, reason: z.string().min(1).max(4000) }).parse(req.body);
    return svc.propose((req.params as { id: string }).id, reviewer(req), b.disposition, b.reason);
  });
  app.post("/v1/cases/:id/decision", async (req) => {
    const b = z.object({ approve: z.boolean(), reason: z.string().max(4000).default("") }).parse(req.body);
    return svc.decide((req.params as { id: string }).id, reviewer(req), b.approve, b.reason);
  });

  app.get("/v1/customers/:id/screenings", async (req) => { reviewer(req); return repo.listScreenings((req.params as { id: string }).id); });
  app.post("/v1/customers/:id/screen", async (req) => {
    const who = reviewer(req);
    const c = await repo.getCustomer((req.params as { id: string }).id);
    if (!c) throw new NotFound("no such customer");
    return svc.screenCustomer(c, who.name);
  });
  app.post("/v1/screenings/:id/review", async (req) => {
    const b = z.object({ outcome: z.enum(["confirmed", "dismissed"]), reason: z.string().min(1).max(4000) }).parse(req.body);
    return svc.reviewScreening((req.params as { id: string }).id, reviewer(req), b.outcome, b.reason);
  });

  app.get("/v1/rules", async (req) => {
    reviewer(req);
    return RULES.map(({ evaluate: _e, ...r }) => r);
  });

  app.get("/v1/audit", async (req) => {
    reviewer(req);
    return repo.auditLog(z.object({ entity: z.string().optional(), entityId: z.string().optional() }).parse(req.query));
  });
  app.get("/v1/audit/verify", async (req) => { reviewer(req); return svc.verifyAudit(); });

  return app;
}
