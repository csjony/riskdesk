import { useEffect, useState } from "react";
import type { AuditEntry } from "@core/audit.js";
import type { Alert, Case, Disposition } from "@core/repo.js";
import type { Customer } from "@core/types.js";
import type { PageProps } from "../App";
import { DISPOSITION, label, when } from "../format";
import { Card, Empty, Score, Status, Icon } from "../ui/bits";

export function CasesPage({ b, go, version }: PageProps) {
  const [cases, setCases] = useState<Case[] | null>(null);
  const [people, setPeople] = useState<Map<string, Customer>>(new Map());
  useEffect(() => { b.cases().then(setCases); b.customers().then(setPeople); }, [b, version]);
  if (!cases) return null;
  const order = { pending_approval: 0, open: 1, closed: 2 } as const;
  const sorted = [...cases].sort((x, y) => order[x.status] - order[y.status] || x.dueAt.getTime() - y.dueAt.getTime());
  return (
    <>
      <div className="page-head">
        <h1>Cases</h1>
        <p>One customer's alerts, worked together. Due dates follow priority: 1 day for high, 3 for medium, 7 for low. Closing a case needs a lead who didn't propose it.</p>
      </div>
      {sorted.length > 0 && (
        <div className="kpis">
          <div className="kpi blue"><span className="ic"><Icon n="folder-open" /></span><div><b>{cases.filter((c) => c.status === "open").length}</b><span>open</span></div></div>
          <div className="kpi amber"><span className="ic"><Icon n="clock" /></span><div><b>{cases.filter((c) => c.status === "pending_approval").length}</b><span>waiting for a lead's approval</span></div></div>
          <div className="kpi red"><span className="ic"><Icon n="triangle-alert" /></span><div><b>{cases.filter((c) => c.status !== "closed" && c.dueAt < b.asOf).length}</b><span>past due</span></div></div>
          <div className="kpi teal"><span className="ic"><Icon n="check" /></span><div><b>{cases.filter((c) => c.status === "closed").length}</b><span>closed, each by a second person</span></div></div>
        </div>
      )}
      {!sorted.length ? <Empty>No cases yet. Open one from the alert queue.</Empty> : (
        <table className="grid">
          <thead><tr><th>Case</th><th>Customer</th><th>Status</th><th>Priority</th><th>Assignee</th><th>Due</th><th>Outcome</th></tr></thead>
          <tbody>{sorted.map((c) => {
            const late = c.status !== "closed" && c.dueAt < b.asOf;
            return (
              <tr key={c.id} className="link" onClick={() => go(`/case/${c.id}`)} tabIndex={0} aria-label={`${c.id}, ${people.get(c.customerId)?.name ?? c.customerId}`}
                onKeyDown={(e) => { if (e.key === "Enter") go(`/case/${c.id}`); }}>
                <td><b>{c.id}</b><small>{c.alertIds.length} alert{c.alertIds.length > 1 ? "s" : ""}</small></td>
                <td>{people.get(c.customerId)?.name ?? c.customerId}</td>
                <td><Status s={c.status} /></td>
                <td><span className={`sev ${c.priority}`}>{c.priority}</span></td>
                <td>{c.assignee}</td>
                <td className={late ? "late" : ""}>{c.status === "closed" ? "–" : `${when(c.dueAt)}${late ? " · overdue" : ""}`}</td>
                <td>{c.closed ? DISPOSITION[c.closed.disposition] : c.proposed ? `Proposed: ${DISPOSITION[c.proposed.disposition]}` : "–"}</td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
    </>
  );
}

export function CasePage({ b, me, id, version, refresh, toast }: PageProps & { id: string }) {
  const [c, setC] = useState<Case | null | undefined>();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [log, setLog] = useState<AuditEntry[]>([]);
  const [who, setWho] = useState<Customer | undefined>();
  const [note, setNote] = useState("");
  const [disp, setDisp] = useState<Disposition>("false_positive");
  const [reason, setReason] = useState("");
  const [back, setBack] = useState("");
  useEffect(() => {
    b.case(id).then(async (k) => {
      setC(k);
      if (!k) return;
      const all = await b.alerts();
      setAlerts(all.filter((a) => k.alertIds.includes(a.id)));
      setLog(await b.audit({ entity: "case", entityId: id }));
      setWho((await b.customers()).get(k.customerId));
    });
  }, [b, id, version]);
  if (c === undefined) return null;
  if (!c) return <Empty>No case {id}.</Empty>;

  const act = async (fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    try { await fn(); toast(ok); after?.(); refresh(); } catch (e) { toast((e as Error).message, "error"); }
  };
  const isLead = me.role === "lead";
  const ownProposal = c.proposed?.by === me.name;

  return (
    <>
      <div className="page-head row">
        <div>
          <a className="back" href="#/cases"><Icon n="chevron-left" sm />Cases</a>
          <h1>{c.id} <Status s={c.status} /></h1>
          <p>{who?.name} · {label(c.priority)} priority · assigned to {c.assignee} · {c.status === "closed" ? `closed ${when(c.closed!.at)}` : `due ${when(c.dueAt)} UTC`}</p>
        </div>
      </div>
      <div className="cols">
        <div>
          <Card title="Alerts in this case">
            {alerts.map((a) => (
              <a key={a.id} className="alert-line" href={`#/alert/${a.id}`}>
                <Score v={a.score} /><span><b>{a.id}</b>{a.hits.map((h) => <span key={h.ruleId} className="reason">{h.reason}</span>)}</span>
              </a>
            ))}
          </Card>
          <Card title="History" aside="from the audit log">
            <ol className="timeline">
              {log.map((e) => (
                <li key={e.seq}>
                  <span className="t">{when(new Date(e.at))}</span>
                  <b>{e.actor}</b> {describe(e)}
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <div>
          {c.status === "closed" && c.closed && (
            <Card title="Outcome">
              <p className="big">{DISPOSITION[c.closed.disposition]}</p>
              <p>Proposed by {c.proposed?.by}, approved by {c.closed.approvedBy}.</p>
              <p className="muted">{c.proposed?.reason}</p>
            </Card>
          )}
          {c.status === "pending_approval" && c.proposed && (
            <Card title="Waiting for approval">
              <p><b>{c.proposed.by}</b> proposes <b>{DISPOSITION[c.proposed.disposition]}</b>.</p>
              <p className="muted">{c.proposed.reason}</p>
              {!isLead ? <p className="hint">A lead approves closures. Switch to Ola Berg or Sam Reyes at the top to try it.</p>
                : ownProposal ? <p className="hint">You proposed this, so another lead has to approve it.</p> : (
                  <>
                    <button className="primary" onClick={() => act(() => b.decide(c.id, me, true, ""), `${c.id} closed`)}>Approve and close</button>
                    <label>Or send it back
                      <textarea value={back} onChange={(e) => setBack(e.target.value)} placeholder="What's missing?" rows={2} />
                    </label>
                    <button disabled={!back.trim()} onClick={() => act(() => b.decide(c.id, me, false, back), "Sent back to the analyst", () => setBack(""))}>Send back</button>
                  </>
                )}
            </Card>
          )}
          {c.status === "open" && (
            <Card title="Propose an outcome">
              <label>Outcome
                <select value={disp} onChange={(e) => setDisp(e.target.value as Disposition)}>
                  {Object.entries(DISPOSITION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>Reason
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="What you found, and why this outcome" />
              </label>
              <button className="primary" disabled={!reason.trim()} onClick={() => act(() => b.propose(c.id, me, disp, reason), "Sent for a lead's approval", () => setReason(""))}>Send for approval</button>
            </Card>
          )}
          {c.status !== "closed" && (
            <Card title="Add a note">
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Calls, documents, what you checked" aria-label="Note" />
              <button disabled={!note.trim()} onClick={() => act(() => b.note(c.id, me, note), "Note added", () => setNote(""))}>Add note</button>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function describe(e: AuditEntry): string {
  const d = e.data as Record<string, string>;
  switch (e.action) {
    case "case.opened": return `opened the case, ${d.priority} priority.`;
    case "case.note": return `noted: ${d.text}`;
    case "case.assigned": return `assigned it to ${d.to}.`;
    case "case.proposed": return `proposed ${DISPOSITION[d.disposition!]?.toLowerCase()}: ${d.reason}`;
    case "case.closed": return "approved the closure.";
    case "case.returned": return `sent it back: ${d.reason}`;
    default: return e.action;
  }
}
