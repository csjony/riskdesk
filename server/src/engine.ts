// Scores a transaction against every rule. Pure apart from tracing: each rule is a span,
// so a trace shows which rules ran, which hit and how long scoring took.

import { trace, SpanStatusCode } from "@opentelemetry/api";
import { RULES } from "./rules/index.js";
import type { Context, Decision, Hit, Rule } from "./types.js";

const tracer = trace.getTracer("riskdesk.engine");
export const REVIEW_AT = 40;
export const BLOCK_AT = 80;

export interface Score {
  score: number;
  decision: Decision;
  hits: Hit[];
}

export function decide(score: number): Decision {
  return score >= BLOCK_AT ? "block" : score >= REVIEW_AT ? "review" : "allow";
}

export function scoreTransaction(ctx: Context, rules: Rule[] = RULES): Score {
  return tracer.startActiveSpan("score transaction", (span) => {
    span.setAttributes({ "tx.id": ctx.tx.id, "tx.kind": ctx.tx.kind, "tx.amount": ctx.tx.amount, "customer.risk_tier": ctx.customer.riskTier });
    const hits: Hit[] = [];
    for (const rule of rules) {
      tracer.startActiveSpan(`rule ${rule.id}`, (rs) => {
        try {
          const h = rule.evaluate(ctx);
          rs.setAttribute("rule.hit", Boolean(h));
          if (h) hits.push({ ruleId: rule.id, severity: rule.severity, score: rule.score, ...h });
        } catch (e) {
          // A broken rule must not stop the others; it shows as an error in the trace.
          rs.recordException(e as Error);
          rs.setStatus({ code: SpanStatusCode.ERROR });
        } finally {
          rs.end();
        }
      });
    }
    // A high-risk customer gets a fixed uplift, so the same behaviour is reviewed sooner.
    const uplift = hits.length && ctx.customer.riskTier === "high" ? 15 : 0;
    const score = Math.min(100, hits.reduce((s, h) => s + h.score, 0) + uplift);
    const decision = decide(score);
    span.setAttributes({ "risk.score": score, "risk.decision": decision, "risk.rules_hit": hits.map((h) => h.ruleId).join(",") });
    span.end();
    return { score, decision, hits };
  });
}
