import { useEffect, useState } from "react";
import type { Alert } from "@core/repo.js";
import type { Customer, Transaction } from "@core/types.js";
import type { PageProps } from "../App";
import type { Span } from "../backend";
import { ago, KIND, money, when } from "../format";
import { Card, Decision, Empty, Score, Status, Waterfall } from "../ui/bits";

export function QueuePage({ b, me, go, version, refresh, toast }: PageProps) {
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [people, setPeople] = useState<Map<string, Customer>>(new Map());
  const [tab, setTab] = useState<"open" | "in_case" | "closed">("open");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [intro, setIntro] = useState(() => b.mode === "demo" && localStorage.getItem("riskdesk.intro") !== "hidden");
  const hideIntro = () => { localStorage.setItem("riskdesk.intro", "hidden"); setIntro(false); };
  useEffect(() => { b.alerts().then(setAlerts); b.customers().then(setPeople); }, [b, version]);
  if (!alerts) return null;
  const shown = alerts.filter((a) => a.status === tab);
  const pickedAlerts = alerts.filter((a) => picked.has(a.id));
  const oneCustomer = new Set(pickedAlerts.map((a) => a.customerId)).size === 1;

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const open = async () => {
    try {
      const c = await b.openCase([...picked], me);
      toast(`Opened ${c.id}, due ${when(c.dueAt)}`);
      setPicked(new Set());
      refresh();
      go(`/case/${c.id}`);
    } catch (e) { toast((e as Error).message, "error"); }
  };

  return (
    <>
      <div className="page-head">
        <h1>Alert queue</h1>
        <p>Transactions the rules scored at 40 or more, highest score first. Pick alerts for one customer to open a case.</p>
      </div>
      {intro && (
        <section className="intro" aria-label="About this demo">
          <button className="close" onClick={hideIntro} aria-label="Hide this introduction">×</button>
          <h2>The console a fraud and anti-money-laundering team works in</h2>
          <p>A payments system sends every transaction to Riskdesk and gets back allow, review or block. What scores 40 or more lands here, with the reason in plain words. Three things to try:</p>
          <ol>
            <li><b>Open the top alert</b> to see each rule that fired, the transactions behind it and the trace of the scoring.</li>
            <li><b>Tick alerts and open a case</b>, propose a closure, then switch "Acting as" to a lead: the same person can't approve their own closure.</li>
            <li><b>Open the audit log</b>, check the chain, then change an entry: the check shows exactly where it was altered.</li>
          </ol>
        </section>
      )}
      <div className="tabs" role="tablist">
        {(["open", "in_case", "closed"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => { setTab(t); setPicked(new Set()); }}>
            {t === "open" ? "Open" : t === "in_case" ? "In a case" : "Closed"} <b>{alerts.filter((a) => a.status === t).length}</b>
          </button>
        ))}
        {tab === "open" && (
          <button className="primary right" disabled={!picked.size || !oneCustomer} onClick={open}
            title={picked.size && !oneCustomer ? "A case covers one customer" : ""}>
            Open case{picked.size ? ` from ${picked.size}` : ""}
          </button>
        )}
      </div>
      {!shown.length ? <Empty>Nothing here.</Empty> : (
        <table className="grid queue">
          <thead><tr>{tab === "open" && <th aria-label="Select" />}<th>Score</th><th>Customer</th><th>Why</th><th>Decision</th><th>Raised</th></tr></thead>
          <tbody>
            {shown.map((a) => {
              const c = people.get(a.customerId);
              return (
                <tr key={a.id} onClick={() => go(`/alert/${a.id}`)} className="link">
                  {tab === "open" && <td onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${a.id}`} checked={picked.has(a.id)} onChange={() => toggle(a.id)} /></td>}
                  <td className="sc"><Score v={a.score} /></td>
                  <td className="who"><b>{c?.name ?? a.customerId}</b><small>{a.customerId}{c?.riskTier === "high" ? " · high-risk customer" : ""}</small></td>
                  <td className="why">{a.hits.map((h) => <span key={h.ruleId}>{h.reason}</span>)}</td>
                  <td className="dec"><Decision d={a.decision} /></td>
                  <td className="when"><span title={when(a.createdAt)}>{ago(a.createdAt, b.asOf)}</span>{a.caseId && <small>{a.caseId}</small>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}

export function AlertPage({ b, me, go, id, version, refresh, toast }: PageProps & { id: string }) {
  const [data, setData] = useState<{ alert: Alert; transactions: Transaction[]; trace: Span[] | null } | null | undefined>();
  const [c, setC] = useState<Customer | undefined>();
  const [history, setHistory] = useState<Transaction[]>([]);
  const [rules, setRules] = useState<Map<string, { name: string; typology: string }>>(new Map());
  useEffect(() => {
    b.alert(id).then(async (d) => {
      setData(d);
      if (!d) return;
      setC((await b.customers()).get(d.alert.customerId));
      setHistory(await b.history(d.alert.customerId));
    });
    b.rules().then((r) => setRules(new Map(r.map((x) => [x.id, x]))));
  }, [b, id, version]);
  if (data === undefined) return null;
  if (!data) return <Empty>No alert {id}.</Empty>;
  const { alert: a, transactions, trace } = data;
  const flagged = new Set(transactions.map((t) => t.id));
  const recent = history.filter((t) => t.createdAt <= a.createdAt).slice(-24);
  const open = async () => {
    try { const k = await b.openCase([a.id], me); refresh(); go(`/case/${k.id}`); } catch (e) { toast((e as Error).message, "error"); }
  };

  return (
    <>
      <div className="page-head row">
        <div>
          <a className="back" href="#/queue">← Queue</a>
          <h1>{a.id} <Decision d={a.decision} /> <Status s={a.status} /></h1>
          <p>{c?.name} · raised {when(a.createdAt)} UTC</p>
        </div>
        <div className="head-actions">
          <Score v={a.score} />
          {a.status === "open" ? <button className="primary" onClick={open}>Open case</button> : a.caseId && <a className="button" href={`#/case/${a.caseId}`}>Go to {a.caseId}</a>}
        </div>
      </div>
      <div className="cols">
        <div>
          <Card title="Why it was flagged">
            {a.hits.map((h) => (
              <div className="hit" key={h.ruleId}>
                <div><b>{rules.get(h.ruleId)?.name ?? h.ruleId}</b><span className={`sev ${h.severity}`}>{h.severity}</span><span className="plus">+{h.score}</span></div>
                <p>{h.reason}</p>
                <small>{rules.get(h.ruleId)?.typology}</small>
              </div>
            ))}
            {a.score > a.hits.reduce((s, h) => s + h.score, 0) && <p className="muted">+{a.score - a.hits.reduce((s, h) => s + h.score, 0)} because the customer is rated high risk.</p>}
          </Card>
          <Card title="Transactions behind it">
            <table className="grid compact">
              <thead><tr><th>When (UTC)</th><th>Kind</th><th>Amount</th><th>Counterparty</th><th>Device</th></tr></thead>
              <tbody>{transactions.map((t) => (
                <tr key={t.id}><td>{when(t.createdAt)}</td><td>{KIND[t.kind]}{t.status === "declined" && <span className="pill s-declined">Declined</span>}</td>
                  <td className="num">{money(t.amount, t.currency)}</td><td>{t.counterparty ?? "–"}{t.country && ` (${t.country})`}</td><td>{t.deviceId}</td></tr>
              ))}</tbody>
            </table>
          </Card>
          {trace && (
            <Card title="How it was scored" aside="OpenTelemetry trace">
              <Waterfall spans={trace} />
              <p className="muted">Every rule runs in its own span, so a slow or failing rule shows up here and in Jaeger or Grafana Tempo, with the score and decision on the root span.</p>
            </Card>
          )}
        </div>
        <div>
          {c && (
            <Card title="Customer">
              <dl className="facts">
                <dt>Name</dt><dd>{c.name}</dd>
                <dt>ID</dt><dd>{c.id}</dd>
                <dt>Country</dt><dd>{c.country}</dd>
                <dt>Customer since</dt><dd>{c.createdAt.toLocaleDateString("en-GB", { month: "short", year: "numeric" })}</dd>
                <dt>Risk rating</dt><dd className={c.riskTier === "high" ? "warn" : ""}>{c.riskTier}</dd>
              </dl>
            </Card>
          )}
          <Card title="Activity before the alert">
            <div className="spark" aria-label="Recent transactions">
              {recent.map((t) => {
                const max = Math.max(...recent.map((x) => x.amount));
                return <span key={t.id} title={`${when(t.createdAt)} · ${KIND[t.kind]} · ${money(t.amount)}`} className={`${flagged.has(t.id) ? "flag" : ""} ${t.kind === "deposit" || t.kind === "transfer_in" ? "in" : ""}`} style={{ height: `${8 + (t.amount / max) * 72}px` }} />;
              })}
            </div>
            <p className="muted">The last {recent.length} transactions, oldest first. Red are the ones in this alert; green is money in.</p>
          </Card>
        </div>
      </div>
    </>
  );
}
