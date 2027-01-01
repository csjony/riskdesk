import { useEffect, useState } from "react";
import type { PageProps } from "../App";
import type { RuleInfo, Telemetry } from "../backend";
import { Card } from "../ui/bits";

export function RulesPage({ b }: PageProps) {
  const [rules, setRules] = useState<RuleInfo[]>([]);
  useEffect(() => { b.rules().then(setRules); }, [b]);
  return (
    <>
      <div className="page-head">
        <h1>Rules</h1>
        <p>Each rule looks for one fraud or money-laundering pattern and explains a hit in a sentence. Scores add up; 40 sends a transaction to review and 80 blocks it. A high-risk customer adds 15. Thresholds here are examples a compliance team would tune.</p>
      </div>
      <Card title="How the queue ranks alerts">
        <p>Every alert in the queue is already over the review line, so its label says what to look at first, never that it is low risk.</p>
        <ul className="rank">
          <li><span className="sevbadge urgent">Urgent</span> The payment is held, or the score is 80 or more. Work these first; the customer is waiting on the decision.</li>
          <li><span className="sevbadge high">High</span> A score of 60 or more, any high-weight rule, or any payment to a high-risk country. A sanctions or terrorist-financing exposure can't wait behind routine alerts, whatever its score.</li>
          <li><span className="sevbadge medium">Medium</span> Everything else from 40 to 59: worth a look today, usually a pattern that needs the customer's context.</li>
        </ul>
        <p className="muted">The weight on each rule below is how much it adds to the score, not the alert's priority.</p>
      </Card>
      <div className="rule-grid">
        {rules.map((r) => (
          <Card key={r.id} title={r.name} aside={<span className="plus">+{r.score}</span>}>
            <p>{r.description}</p>
            <p className="muted">{r.typology}</p>
            <p className="rule-foot"><span className={`sev ${r.severity}`}>{r.severity} weight</span><code>{r.id}</code>{r.hits !== undefined && <span>{r.hits} alert{r.hits === 1 ? "" : "s"}</span>}</p>
          </Card>
        ))}
      </div>
    </>
  );
}

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0; };

export function TelemetryPage({ b }: PageProps) {
  const [t, setT] = useState<Telemetry | null>(null);
  const [rules, setRules] = useState<RuleInfo[]>([]);
  useEffect(() => { b.telemetry().then(setT); b.rules().then(setRules); }, [b]);
  if (!t) return <p className="empty">Telemetry for a live server is in your OpenTelemetry backend.</p>;
  const buckets = [0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5];
  const counts = buckets.map((hi, i) => t.latencies.filter((x) => x <= hi && x > (buckets[i - 1] ?? 0)).length);
  const maxC = Math.max(...counts, 1);
  const maxHits = Math.max(...rules.map((r) => r.hits ?? 0), 1);
  const total = t.decisions.allow! + t.decisions.review! + t.decisions.block!;
  return (
    <>
      <div className="page-head">
        <h1>Telemetry</h1>
        <p>From the OpenTelemetry spans and metrics recorded while the demo data was scored. In production the same signals go over OTLP to a collector, then to Jaeger or Tempo for traces and Prometheus for metrics; <code>docker compose up</code> starts that stack.</p>
      </div>
      <div className="stats">
        <div><b>{t.scored.toLocaleString()}</b><span>transactions scored</span></div>
        <div><b>{pct(t.latencies, 50).toFixed(2)} ms</b><span>median time to score</span></div>
        <div><b>{pct(t.latencies, 95).toFixed(2)} ms</b><span>95th percentile</span></div>
        <div><b>{pct(t.latencies, 99).toFixed(2)} ms</b><span>99th percentile</span></div>
      </div>
      <div className="cols even">
        <Card title="Time to score a transaction" aside="riskdesk.scoring.duration">
          <div className="hist">
            {counts.map((c, i) => (
              <div key={i}><span style={{ height: `${(c / maxC) * 100}%` }} title={`${c} transactions`} /><small>≤{buckets[i]}</small></div>
            ))}
          </div>
          <p className="muted">Milliseconds, from loading the customer's context to the decision. These are in-memory numbers; with PostgreSQL the indexed context queries dominate.</p>
        </Card>
        <Card title="Decisions" aside="riskdesk.transactions.scored">
          {(["allow", "review", "block"] as const).map((k) => (
            <div className="bar-row" key={k}>
              <span>{k === "allow" ? "Allowed" : k === "review" ? "Sent to review" : "Blocked"}</span>
              <span className="bar"><span className={`d-${k}`} style={{ width: `${Math.max(0.5, (t.decisions[k]! / total) * 100)}%` }} /></span>
              <b>{t.decisions[k]}</b>
            </div>
          ))}
          <p className="muted">{((1 - t.decisions.allow! / total) * 100).toFixed(1)}% of transactions needed a person, which is what keeps a team's queue workable. Most of the reviews here are one customer's: an open sanctions match holds every payment until someone decides.</p>
        </Card>
      </div>
      <Card title="Alerts by rule" aside="riskdesk.rule.hits">
        {rules.map((r) => (
          <div className="bar-row" key={r.id}><span>{r.name}</span><span className="bar"><span style={{ width: `${((r.hits ?? 0) / maxHits) * 100}%` }} /></span><b>{r.hits}</b></div>
        ))}
      </Card>
    </>
  );
}
