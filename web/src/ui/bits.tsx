import type { ReactNode } from "react";
import type { Span } from "../backend";

export const Score = ({ v }: { v: number }) => <span className={`score ${v >= 80 ? "hi" : v >= 60 ? "mid" : "lo"}`}>{v}</span>;
export const Decision = ({ d }: { d: string }) => <span className={`pill d-${d}`}>{d === "block" ? "Blocked" : d === "review" ? "Review" : "Allowed"}</span>;
export const Status = ({ s }: { s: string }) => <span className={`pill s-${s}`}>{({ open: "Open", in_case: "In a case", closed: "Closed", pending_approval: "Waiting for approval", potential_match: "Potential match", confirmed: "Confirmed", dismissed: "Dismissed", clear: "Clear" } as Record<string, string>)[s] ?? s}</span>;
export const Card = ({ title, children, aside }: { title?: string; children: ReactNode; aside?: ReactNode }) => (
  <section className="card">{title && <h2>{title}{aside && <span className="aside">{aside}</span>}</h2>}{children}</section>
);
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

/** A trace as a waterfall: each span a bar, indented under its parent. */
export function Waterfall({ spans }: { spans: Span[] }) {
  const depth = new Map<string, number>();
  for (const s of spans) depth.set(s.spanId, s.parentId && depth.has(s.parentId) ? depth.get(s.parentId)! + 1 : 0);
  const total = Math.max(...spans.map((s) => s.startMs + s.durationMs), 0.001);
  return (
    <div className="waterfall">
      <div className="wf-head"><span>Span</span><span>{total.toFixed(2)} ms in all</span></div>
      {spans.map((s) => {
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
