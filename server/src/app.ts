import Fastify, { type FastifyRequest } from "fastify";
import { z } from "zod";
import { authenticate, type TokenEntry } from "./auth.js";
import { RULES } from "./rules/index.js";
import type { Repo } from "./repo.js";
import { Conflict, Forbidden, NotFound, Service, Unprocessable, type Actor } from "./service.js";

const Id = z.string().min(1).max(64);
const When = z.iso.datetime({ offset: true }).transform((s) => new Date(s))
  // A rule looks back from a payment's own time, so a date far ahead would hide everything that follows it.
  .refine((d) => d.getTime() <= Date.now() + 5 * 60_000, "is in the future");
const TxBody = z.object({
  id: Id,
  customerId: Id,
  kind: z.enum(["deposit", "withdrawal", "transfer_out", "transfer_in", "card_charge"]),
  amount: z.number().positive().max(1e10).multipleOf(0.01),
  currency: z.string().regex(/^[A-Z]{3}$/),
  counterparty: z.string().max(64).nullable().default(null),
  country: z.string().regex(/^[A-Z]{2}$/).nullable().default(null),
  deviceId: z.string().max(128).nullable().default(null),
  ip: z.union([z.ipv4(), z.ipv6()]).nullable().default(null),
  status: z.enum(["completed", "declined"]).default("completed"),
  createdAt: When.default(() => new Date()),
});
const CustomerBody = z.object({
  name: z.string().trim().min(1).max(200),
  country: z.string().regex(/^[A-Z]{2}$/),
  dob: z.iso.date().optional(),
  riskTier: z.enum(["low", "medium", "high"]).optional(),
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
    if (err instanceof Forbidden || err instanceof NotFound || err instanceof Conflict || err instanceof Unprocessable) return reply.code(err.status).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message }); // malformed JSON, a body too large
    app.log.error(err);
    return reply.code(500).send({ error: "internal error" });
  });

  const reviewer = (req: FastifyRequest): Actor => {
    if (req.who?.role !== "analyst" && req.who?.role !== "lead") throw new Forbidden("an analyst or lead token is needed");
    return req.who;
  };

  const ingest = (req: FastifyRequest) => {
    if (req.who?.role !== "ingest") throw new Forbidden("an ingest token is needed");
    return req.who.name;
  };
  const idOf = (req: FastifyRequest) => Id.parse((req.params as { id: string }).id);

  app.get("/healthz", async () => ({ ok: true }));

  // The customer system keeps customers up to date here. A new one, or a new name, is screened at once.
  app.put("/v1/customers/:id", async (req, reply) => {
    const who = ingest(req);
    const { customer, screening } = await svc.saveCustomer({ id: idOf(req), ...CustomerBody.parse(req.body) }, who);
    return reply.code(200).send({ id: customer.id, riskTier: customer.riskTier, screening: screening?.status ?? "unchanged" });
  });
  app.post("/v1/customers/:id/profile-changes", async (req, reply) => {
    ingest(req);
    const b = z.object({ kind: z.enum(["password_reset", "email_change", "phone_change"]), at: When.default(() => new Date()) }).parse(req.body);
    await svc.profileChanged(idOf(req), b.kind, b.at);
    return reply.code(204).send();
  });

  // Called by the payments system for every transaction; answers allow, review or block.
  app.post("/v1/transactions", async (req, reply) => {
    ingest(req);
    const r = await svc.ingest(TxBody.parse(req.body));
    return reply.code(201).send({ decision: r.decision, score: r.score, alertId: r.alertId, hold: r.hold,
      rules: r.hits.map((h) => ({ id: h.ruleId, reason: h.reason })), failedRules: r.failedRules });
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
  const team = new Set(tokens.filter((t) => t.role !== "ingest").map((t) => t.name));
  app.post("/v1/cases/:id/assign", async (req) => {
    const { to } = z.object({ to: z.string().refine((n) => team.has(n), "is nobody on the team") }).parse(req.body);
    return svc.assign((req.params as { id: string }).id, reviewer(req), to);
  });
  app.post("/v1/cases/:id/propose", async (req) => {
    const b = z.object({ disposition: Disposition, reason: z.string().min(1).max(4000) }).parse(req.body);
    return svc.propose((req.params as { id: string }).id, reviewer(req), b.disposition, b.reason);
  });
  app.post("/v1/cases/:id/decision", async (req) => {
    const b = z.object({ approve: z.boolean(), reason: z.string().max(4000).default("") }).parse(req.body);
    return svc.decide((req.params as { id: string }).id, reviewer(req), b.approve, b.reason);
  });

  app.get("/v1/screenings", async (req) => { reviewer(req); return repo.listScreenings(); });
  app.post("/v1/customers/:id/unfreeze", async (req) => {
    const b = z.object({ reason: z.string().min(1).max(4000) }).parse(req.body);
    return svc.unfreeze(idOf(req), reviewer(req), b.reason);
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
  // Keep the head it answers with somewhere else, and send it as ?seq=&hash= next time.
  app.get("/v1/audit/verify", async (req) => {
    reviewer(req);
    const noted = z.object({ seq: z.coerce.number().int().positive(), hash: z.string().regex(/^[0-9a-f]{64}$/) });
    return svc.verifyAudit(Object.keys(req.query as object).length ? noted.parse(req.query) : undefined);
  });

  return app;
}
