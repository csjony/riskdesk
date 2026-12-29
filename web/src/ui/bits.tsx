import type React from "react";
import type { ReactNode } from "react";
import type { Span } from "../backend";

export const Icon = ({ n, sm }: { n: string; sm?: boolean }) => <svg className={`icon${sm ? " sm" : ""}`} aria-hidden="true"><use href={`#i-${n}`} /></svg>;
export const Score = ({ v, sev }: { v: number; sev?: "urgent" | "high" | "medium" }) => (
  <span className={`score ${sev ? { urgent: "hi", high: "mid", medium: "lo" }[sev] : v >= 80 ? "hi" : v >= 60 ? "mid" : "lo"}`} style={{ "--v": Math.min(100, v) } as React.CSSProperties} role="img" aria-label={`Risk score ${v} of 100`}><b>{v}</b></span>
);
export const Decision = ({ d }: { d: string }) => <span className={`pill d-${d}`}>{d === "block" ? <><Icon n="lock" sm />Blocked</> : d === "review" ? <><Icon n="clock" sm />Review</> : <><Icon n="check" sm />Allowed</>}</span>;
export const Status = ({ s }: { s: string }) => <span className={`pill s-${s}`}>{({ open: "Open", in_case: "In a case", closed: "Closed", pending_approval: "Waiting for approval", potential_match: "Potential match", confirmed: "Confirmed", dismissed: "Dismissed", clear: "Clear" } as Record<string, string>)[s] ?? s}</span>;
export const Card = ({ title, children, aside }: { title?: string; children: ReactNode; aside?: ReactNode }) => (
  <section className="card">{title && <h2>{title}{aside && <span className="aside">{aside}</span>}</h2>}{children}</section>
);
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

/** A trace as a waterfall: each span a bar, indented under its parent. */
export function Waterfall({ spans }: { spans: Span[] }) {
  // Parents before their children, siblings in the order they started.
  const ids = new Set(spans.map((s) => s.spanId));
  const kids = new Map<string | null, Span[]>();
  for (const s of spans) { const p = s.parentId && ids.has(s.parentId) ? s.parentId : null; kids.set(p, [...(kids.get(p) ?? []), s]); }
  const depth = new Map<string, number>();
  const ordered: Span[] = [];
  const walk = (p: string | null, d: number) => {
    for (const s of [...(kids.get(p) ?? [])].sort((a, b) => a.startMs - b.startMs)) { depth.set(s.spanId, d); ordered.push(s); walk(s.spanId, d + 1); }
  };
  walk(null, 0);
  const total = Math.max(...spans.map((s) => s.startMs + s.durationMs), 0.001);
  return (
    <div className="waterfall">
      <div className="wf-head"><span>Span</span><span>{total.toFixed(2)} ms in all</span></div>
      {ordered.map((s) => {
        const hit = s.attributes["rule.hit"] === true;
        return (
          <div className={`wf-row ${hit ? "hit" : ""}`} key={s.spanId} title={Object.entries(s.attributes).map(([k, v]) => `${k}: ${v}`).join("\n")}>
            <span className="wf-name" style={{ paddingLeft: `${(depth.get(s.spanId) ?? 0) * 14}px` }}>{s.name}{hit && <em> hit</em>}</span>
            <span className="wf-track">
              <span className="wf-bar" style={{ left: `${(s.startMs / total) * 100}%`, width: `${Math.max(0.6, (s.durationMs / total) * 100)}%` }} />
            </span>
            <span className="wf-ms">{s.durationMs < 0.1 ? "<0.1" : s.durationMs.toFixed(2)} ms</span>
          </div>
        );
      })}
    </div>
  );
}
