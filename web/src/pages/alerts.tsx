import { useEffect, useState } from "react";
import type { Alert } from "@core/repo.js";
import type { Customer, Transaction } from "@core/types.js";
import type { PageProps } from "../App";
import type { Related, Span } from "../backend";
import { ago, KIND, money, when } from "../format";
import { Card, Decision, Empty, Icon, Score, Status, Waterfall } from "../ui/bits";
import type { Case } from "@core/repo.js";

// Priority, in words and an icon shape as well as colour. Everything in the queue is already over the
// review line, so the levels rank what to look at first; none of them means "low risk".
//   Urgent: the payment is held, or the score is 80 or more.
//   High:   60 or more, or any high-weight rule, or a payment to a high-risk country.
//   Medium: the rest (40 to 59).
export type Priority = "urgent" | "high" | "medium";
export const priority = (a: Alert): Priority =>
  a.decision === "block" || a.score >= 80 ? "urgent"
  : a.score >= 60 || a.hits.some((h) => h.severity === "high" || h.ruleId === "high_risk_country") ? "high"
  : "medium";
export const PRIORITY_TEXT: Record<Priority, string> = { urgent: "Urgent", high: "High", medium: "Medium" };
// Why an alert got its priority, in a few words, so two alerts with the same score but different
// priorities don't look like a mistake.
export const priorityWhy = (a: Alert): string =>
  a.decision === "block" ? "payment held"
  : a.score >= 80 ? "score 80 or more"
  : a.score >= 60 ? "score 60 or more"
  : a.hits.some((h) => h.ruleId === "high_risk_country") ? "high-risk country"
  : a.hits.some((h) => h.severity === "high") ? "a high-weight rule fired"
  : "score 40 to 59";
export const SevBadge = ({ a, why = false }: { a: Alert; why?: boolean }) => {
  const s = priority(a);
  return (
    <span className="sevwrap" title={`${PRIORITY_TEXT[s]} priority: ${priorityWhy(a)}`}>
      <span className={`sevbadge ${s}`}><Icon n={s === "urgent" ? "triangle-alert" : s === "high" ? "circle-alert" : "info"} sm />{PRIORITY_TEXT[s]}</span>
      {why && <span className="sevwhy">{priorityWhy(a)}</span>}
    </span>
  );
};

export function QueuePage({ b, me, go, version, refresh, toast }: PageProps) {
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [people, setPeople] = useState<Map<string, Customer>>(new Map());
  const [cases, setCases] = useState<Case[]>([]);
  const [matches, setMatches] = useState(0);
  const [tab, setTab] = useState<"open" | "in_case" | "closed">("open");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<string | null>(null);
  // Narrowing the queue: words to match (name, alert ID or reason), a priority, and the order.
  const [q, setQ] = useState("");
  const [pri, setPri] = useState<Priority | "all">("all");
  const [order, setOrder] = useState<"priority" | "newest" | "score">("priority");
  const [detail, setDetail] = useState<{ alert: Alert; transactions: Transaction[] } | null>(null);
  const [intro, setIntro] = useState(() => b.mode === "demo" && localStorage.getItem("riskdesk.intro") !== "hidden");
  const hideIntro = () => { localStorage.setItem("riskdesk.intro", "hidden"); setIntro(false); };
  useEffect(() => {
    b.alerts().then(setAlerts); b.customers().then(setPeople); b.cases().then(setCases);
    b.screenings().then((x) => setMatches(x.filter((m) => m.status === "potential_match").length));
  }, [b, version]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const inTab = (alerts ?? []).filter((a) => a.status === tab);
  const rank: Record<Priority, number> = { urgent: 0, high: 1, medium: 2 };
  const shown = inTab
    .filter((a) => pri === "all" || priority(a) === pri)
    .filter((a) => !words.length || words.every((w) => `${a.id} ${a.customerId} ${people.get(a.customerId)?.name ?? ""} ${a.hits.map((h) => h.reason).join(" ")}`.toLowerCase().includes(w)))
    .sort((x, y) => order === "newest" ? +new Date(y.createdAt) - +new Date(x.createdAt)
      : order === "score" ? y.score - x.score
      : rank[priority(x)] - rank[priority(y)] || y.score - x.score);
  const byPri = (p: Priority) => inTab.filter((a) => priority(a) === p).length;
  const current = sel && shown.some((a) => a.id === sel) ? sel : shown[0]?.id ?? null;
  useEffect(() => {
    if (!current) { setDetail(null); return; }
    b.alert(current).then((d) => setDetail(d ? { alert: d.alert, transactions: d.transactions } : null));
  }, [b, current, version]);
  if (!alerts) return null;
  const pickedAlerts = alerts.filter((a) => picked.has(a.id));
  const oneCustomer = new Set(pickedAlerts.map((a) => a.customerId)).size === 1;
  const openAlerts = alerts.filter((a) => a.status === "open");
  const activeCases = cases.filter((c) => c.status !== "closed");
  const overdue = activeCases.filter((c) => c.dueAt < b.asOf).length;
  const waiting = cases.filter((c) => c.status === "pending_approval").length;
  const blocked = openAlerts.filter((a) => a.decision === "block").length;

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const openCase = async (ids: string[]) => {
    try {
      const c = await b.openCase(ids, me);
      toast(`Opened ${c.id}, due ${when(c.dueAt)}`);
      setPicked(new Set());
      refresh();
      go(`/case/${c.id}`);
    } catch (e) { toast((e as Error).message, "error"); }
  };
  const move = (step: number) => {
    const i = shown.findIndex((a) => a.id === current);
    const next = shown[Math.min(shown.length - 1, Math.max(0, i + step))];
    if (next) { setSel(next.id); document.getElementById(`q-${next.id}`)?.focus(); }
  };
  const d = detail && detail.alert.id === current ? detail : null;
  const dc = d ? people.get(d.alert.customerId) : undefined;
  const sameCustomer = d ? openAlerts.filter((a) => a.customerId === d.alert.customerId) : [];

  return (
    <>
      <div className="page-head row">
        <div>
          <h1>Alert queue</h1>
          <p className="summary">
            <a href="#/queue" onClick={(e) => { e.preventDefault(); setTab("open"); }}><b>{openAlerts.length}</b> open</a>
            <span><b className={blocked ? "red-t" : ""}>{blocked}</b> payment{blocked === 1 ? "" : "s"} held</span>
            <a href="#/screening"><b>{matches}</b> sanctions match{matches === 1 ? "" : "es"} to review</a>
            <a href="#/cases"><b className={overdue ? "red-t" : ""}>{overdue}</b> of {activeCases.length} cases overdue</a>
            <a href="#/cases"><b>{waiting}</b> waiting for a lead</a>
          </p>
        </div>
      </div>
      {intro && (
        <div className="intro-line" role="note">
          <Icon n="info" sm />
          <span>Made-up data. Try: pick an alert and open a case, then switch "Acting as" to a lead to approve it, or change an entry in the <a href="#/audit">audit log</a>.</span>
          <button className="close" onClick={hideIntro} aria-label="Hide this tip"><Icon n="x" sm /></button>
        </div>
      )}
      <div className="triage">
        <section className="qlist" aria-label="Alerts">
          <div className="qbar">
            <div role="tablist" aria-label="Alert status" className="seg">
              {(["open", "in_case", "closed"] as const).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => { setTab(t); setPicked(new Set()); setSel(null); }}>
                  {t === "open" ? "Open" : t === "in_case" ? "In a case" : "Closed"} <b>{alerts.filter((a) => a.status === t).length}</b>
                </button>
              ))}
            </div>
            <label className="qsort"><Icon n="arrow-down-up" sm /><span className="vh">Order</span>
              <select value={order} onChange={(e) => setOrder(e.target.value as typeof order)}>
                <option value="priority">Priority first</option><option value="newest">Newest first</option><option value="score">Highest score</option>
              </select>
            </label>
            {tab === "open" && picked.size > 0 && (
              <button className="primary sm" disabled={!oneCustomer} onClick={() => openCase([...picked])} title={!oneCustomer ? "A case covers one customer" : ""}>
                Open case from {picked.size}
              </button>
            )}
          </div>
          <div className="qfilter">
            <label className="qsearch"><Icon n="search" sm /><span className="vh">Filter alerts</span>
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, alert ID or reason" />
            </label>
            <div className="seg sm" role="group" aria-label="Priority">
              {(["all", "urgent", "high", "medium"] as const).map((p) => (
                <button key={p} type="button" aria-pressed={pri === p} className={pri === p ? "on" : ""} onClick={() => setPri(p)}>
                  {p === "all" ? "All" : PRIORITY_TEXT[p]}{p !== "all" && <b>{byPri(p)}</b>}
                </button>
              ))}
            </div>
          </div>
          {!shown.length ? <Empty>{inTab.length ? <>No alert matches. <button type="button" className="link" onClick={() => { setQ(""); setPri("all"); }}>Clear the filters</button></> : "Nothing here."}</Empty> : (
            <ul className="qitems" onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); move(1); }
              if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); move(-1); }
            }}>
              {shown.map((a) => {
                const c = people.get(a.customerId);
                const on = a.id === current;
                return (
                  <li key={a.id} className={`qitem sev-${priority(a)} ${on ? "on" : ""}`}>
                    {tab === "open" && <input type="checkbox" aria-label={`Select ${a.id}`} checked={picked.has(a.id)} onChange={() => toggle(a.id)} />}
                    <button id={`q-${a.id}`} className="qmain" aria-current={on ? "true" : undefined}
                      onClick={() => { if (on && matchMedia("(max-width: 1099px)").matches) go(`/alert/${a.id}`); else setSel(a.id); }}
                      onDoubleClick={() => go(`/alert/${a.id}`)}>
                      <Score v={a.score} sev={priority(a)} />
                      <span className="qtext">
                        <span className="qtop"><b>{c?.name ?? a.customerId}</b><SevBadge a={a} why={a.decision !== "block"} />{a.decision === "block" && <span className="pill d-block"><Icon n="lock" sm />Held</span>}</span>
                        <span className="qwhy">{a.hits[0]?.reason}{a.hits.length > 1 && <em> +{a.hits.length - 1} more</em>}</span>
                      </span>
                      <span className="qwhen">{ago(a.createdAt, b.asOf)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="qhint muted">↑ ↓ to move, Enter to preview, double-click or the button to open the full alert.</p>
        </section>
        <aside className="qpreview" aria-label="Selected alert" aria-live="polite">
          {!d ? <div className="empty">Pick an alert to see its evidence here.</div> : (
            <>
              <div className="pv-head">
                <Score v={d.alert.score} sev={priority(d.alert)} />
                <div>
                  <h2 className="pv-title">{dc?.name ?? d.alert.customerId} <SevBadge a={d.alert} why /></h2>
                  <p className="muted">{d.alert.id} · {d.alert.customerId}{dc?.riskTier === "high" ? " · high-risk customer" : ""} · raised {when(d.alert.createdAt)} UTC</p>
                </div>
              </div>
              <h3 className="pv-h">Why it was flagged</h3>
              {d.alert.hits.map((h) => (
                <div className="pv-hit" key={h.ruleId}><b className="plus">+{h.score}</b><span>{h.reason}</span></div>
              ))}
              <h3 className="pv-h">The {d.transactions.length} transaction{d.transactions.length > 1 ? "s" : ""} behind it</h3>
              <ul className="pv-tx">
                {d.transactions.slice(0, 6).map((t) => (
                  <li key={t.id}><span>{when(t.createdAt)}</span><span>{KIND[t.kind]}{t.country ? ` to ${t.country}` : ""}{t.status === "declined" ? " · declined" : ""}</span><b>{money(t.amount, t.currency)}</b></li>
                ))}
                {d.transactions.length > 6 && <li className="muted">and {d.transactions.length - 6} more</li>}
              </ul>
              <div className="pv-actions">
                {d.alert.status === "open" ? (
                  <button className="primary" onClick={() => openCase(sameCustomer.map((a) => a.id))}>
                    Open a case{sameCustomer.length > 1 ? ` with all ${sameCustomer.length} of their alerts` : ""}
                  </button>
                ) : d.alert.caseId && <a className="button" href={`#/case/${d.alert.caseId}`}>Go to {d.alert.caseId}</a>}
                <a className="button ghost" href={`#/alert/${d.alert.id}`}>Full alert<Icon n="arrow-up-right" sm /></a>
              </div>
              <p className="muted small">{d.alert.decision === "block" ? "The payment is held until the case is decided." : "The payment went through; review decides whether to act."}</p>
            </>
          )}
        </aside>
      </div>
    </>
  );
}

export function AlertPage({ b, me, go, id, version, refresh, toast }: PageProps & { id: string }) {
  const [data, setData] = useState<{ alert: Alert; transactions: Transaction[]; trace: Span[] | null } | null | undefined>();
  const [c, setC] = useState<Customer | undefined>();
  const [history, setHistory] = useState<Transaction[]>([]);
  const [related, setRelated] = useState<Related[]>([]);
  const [names, setNames] = useState<Map<string, Customer>>(new Map());
  const [rules, setRules] = useState<Map<string, { name: string; typology: string }>>(new Map());
  useEffect(() => {
    b.alert(id).then(async (d) => {
      setData(d);
      if (!d) return;
      const all = await b.customers();
      setNames(all);
      setC(all.get(d.alert.customerId));
      setHistory(await b.history(d.alert.customerId));
      setRelated(await b.related(d.alert.customerId, d.transactions, d.alert.createdAt));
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

  const parts = a.hits.map((h) => ({ label: rules.get(h.ruleId)?.name ?? h.ruleId, v: h.score, sev: h.severity }));
  const extra = a.score - parts.reduce((s2, p) => s2 + p.v, 0);
  if (extra > 0) parts.push({ label: "High-risk customer", v: extra, sev: "low" });

  return (
    <>
      <div className="page-head">
        <a className="back" href="#/queue"><Icon n="chevron-left" sm />Alerts</a>
        <h1>{c?.name ?? a.customerId} <SevBadge a={a} why /> <Decision d={a.decision} /> <Status s={a.status} /></h1>
        <p>{a.id} · {a.customerId} · raised {when(a.createdAt)} UTC</p>
      </div>
      <section className="decide" aria-label="Decision">
        <Score v={a.score} sev={priority(a)} />
        <div className="decide-text">
          <b>{a.status === "open" ? (a.decision === "block" ? "The payment is held until a case decides it. Open one to work it." : "The payment went through. Open a case if the evidence warrants one.") : a.status === "in_case" ? `Being worked in ${a.caseId}.` : `Closed${a.caseId ? ` in ${a.caseId}` : ""}.`}</b>
          <div className="stack-bar" role="img" aria-label={`Score ${a.score}: ${parts.map((p) => `${p.label} ${p.v}`).join(", ")}; 40 sends it to review`}>
            {parts.map((p) => <span key={p.label} className={`seg ${p.sev}`} style={{ width: `${p.v}%` }} title={`${p.label} +${p.v}`} />)}
            <i style={{ left: "40%" }} />
          </div>
          <span className="muted small">{parts.map((p) => `${p.label} +${p.v}`).join(" · ")}. 40 or more goes to review (the line).</span>
        </div>
        <div className="head-actions">
          {a.status === "open" ? <button className="primary" onClick={open}>Open case</button> : a.caseId && <a className="button" href={`#/case/${a.caseId}`}>Go to {a.caseId}</a>}
        </div>
      </section>
      <div className="cols">
        <div>
          <Card title="Evidence">
            {a.hits.map((h) => (
              <div className="hit" key={h.ruleId}>
                <div><b>{rules.get(h.ruleId)?.name ?? h.ruleId}</b><span className="plus">+{h.score}</span></div>
                <p>{h.reason}</p>
                <small>{rules.get(h.ruleId)?.typology}</small>
              </div>
            ))}
            <h3 className="pv-h">The transactions behind it</h3>
            <table className="grid compact">
              <thead><tr><th>When (UTC)</th><th>Kind</th><th className="num">Amount</th><th>Counterparty</th><th>Device</th></tr></thead>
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
          {b.mode === "demo" && (
            <Card title="Linked customers" aside="same device or payee">
              {related.length ? (
                <ul className="linked">
                  {related.slice(0, 6).map((r) => (
                    <li key={`${r.customerId}${r.via}${r.value}`}>
                      <Icon n={r.via === "device" ? "smartphone" : "landmark"} sm />
                      <span><b>{names.get(r.customerId)?.name ?? r.customerId}</b><small>{r.via === "device" ? "same device" : "pays the same account"} <code>{r.value}</code></small></span>
                      <span className="linked-n">{r.count} {r.count === 1 ? "payment" : "payments"}<small>last {when(r.last)}</small></span>
                    </li>
                  ))}
                  {related.length > 6 && <li className="muted small">and {related.length - 6} more links</li>}
                </ul>
              ) : <p className="muted">No other customer used these devices or paid these accounts before the alert.</p>}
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
