import { useEffect, useState } from "react";
import type { AuditEntry } from "@core/audit.js";
import type { PageProps } from "../App";
import { verifyChain } from "../backend";
import { when } from "../format";
import { Card } from "../ui/bits";

type Result = ReturnType<typeof verifyChain>;

export function AuditPage({ b, version, refresh }: PageProps) {
  const [log, setLog] = useState<AuditEntry[] | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => { b.audit().then((l) => { setLog(l); setResult(verifyChain(l)); }); }, [b, version]);
  if (!log) return null;
  const shown = log.filter((e) => !filter || `${e.actor} ${e.action} ${e.entityId}`.toLowerCase().includes(filter.toLowerCase())).slice(-200).reverse();
  const target = log.find((e) => e.action === "case.closed") ?? log[Math.floor(log.length / 2)];

  return (
    <>
      <div className="page-head">
        <h1>Audit log</h1>
        <p>Every alert, screening and case decision, append-only. Each entry holds the SHA-256 of the one before it, so changing or removing any entry breaks the chain from that point. The database also refuses updates and deletes on the table.</p>
      </div>
      <Card>
        <div className={`verify ${result?.ok ? "ok" : "bad"}`}>
          {result?.ok ? <><b>Chain intact.</b> {result.count} entries checked in your browser.</>
            : result && !result.ok && <><b>Chain broken at entry {result.brokenAt}:</b> {result.reason}.</>}
          <span className="right">
            <button onClick={() => setResult(verifyChain(log))}>Check again</button>
            {b.tamper && result?.ok && target && (
              <button className="danger" onClick={async () => { await b.tamper!(target.seq); refresh(); }}>Change entry {target.seq} and check</button>
            )}
          </span>
        </div>
      </Card>
      <div className="tabs"><input className="search" placeholder="Filter by person, action or case" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter" /></div>
      <table className="grid compact mono">
        <thead><tr><th>#</th><th>When (UTC)</th><th>Who</th><th>Action</th><th>On</th><th>Hash</th><th>Previous</th></tr></thead>
        <tbody>{shown.map((e) => (
          <tr key={e.seq} className={!result?.ok && result && e.seq >= result.brokenAt ? "broken" : ""}>
            <td>{e.seq}</td><td>{when(new Date(e.at))}</td><td>{e.actor}</td><td>{e.action}</td><td>{e.entityId}</td>
            <td title={e.hash}>{e.hash.slice(0, 10)}…</td><td title={e.prevHash}>{e.prevHash.slice(0, 10)}…</td>
          </tr>
        ))}</tbody>
      </table>
    </>
  );
}
