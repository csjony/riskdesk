import { useCallback, useEffect, useMemo, useState } from "react";
import type { Actor } from "@core/service.js";
import type { Backend } from "./backend";
import { AlertPage, QueuePage } from "./pages/alerts";
import { AuditPage } from "./pages/audit";
import { CasePage, CasesPage } from "./pages/cases";
import { RulesPage, TelemetryPage } from "./pages/insight";
import { ScreeningPage } from "./pages/screening";

export interface PageProps { b: Backend; me: Actor; go: (path: string) => void; refresh: () => void; version: number; toast: (msg: string, kind?: "ok" | "error") => void }

const useHash = () => {
  const [h, setH] = useState(() => location.hash.slice(1) || "/queue");
  useEffect(() => {
    const on = () => { setH(location.hash.slice(1) || "/queue"); window.scrollTo(0, 0); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return h;
};

export function App({ backend: b }: { backend: Backend }) {
  const path = useHash();
  const [me, setMe] = useState<Actor>(b.actors[0]!);
  const [version, setVersion] = useState(0);
  const [counts, setCounts] = useState({ alerts: 0, cases: 0, approvals: 0, screening: 0 });
  const [toastMsg, setToast] = useState<{ msg: string; kind: "ok" | "error" } | null>(null);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const toast = useCallback((msg: string, kind: "ok" | "error" = "ok") => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 4200);
  }, []);
  const go = useCallback((p: string) => { location.hash = p; }, []);

  useEffect(() => {
    (async () => {
      const [a, c, s] = await Promise.all([b.alerts(), b.cases(), b.screenings()]);
      setCounts({
        alerts: a.filter((x) => x.status === "open").length,
        cases: c.filter((x) => x.status !== "closed").length,
        approvals: c.filter((x) => x.status === "pending_approval").length,
        screening: s.filter((x) => x.status === "potential_match").length,
      });
    })();
  }, [b, version]);

  const [, section, id] = path.split("/");
  const props: PageProps = { b, me, go, refresh, version, toast };
  const page = useMemo(() => {
    switch (section) {
      case "alert": return <AlertPage {...props} id={id!} />;
      case "cases": return <CasesPage {...props} />;
      case "case": return <CasePage {...props} id={id!} />;
      case "screening": return <ScreeningPage {...props} />;
      case "audit": return <AuditPage {...props} />;
      case "rules": return <RulesPage {...props} />;
      case "telemetry": return <TelemetryPage {...props} />;
      default: return <QueuePage {...props} />;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, id, me, version]);

  const nav: [string, string, number | null, string[]][] = [
    ["/queue", "Alert queue", counts.alerts, ["queue", "alert"]],
    ["/cases", "Cases", counts.cases, ["cases", "case"]],
    ["/screening", "Screening", counts.screening, ["screening"]],
    ["/audit", "Audit log", null, ["audit"]],
    ["/rules", "Rules", null, ["rules"]],
    ["/telemetry", "Telemetry", null, ["telemetry"]],
  ];

  return (
    <div className="shell">
      <aside className="side">
        <a className="brand" href="#/queue"><span className="logo" aria-hidden>◆</span> Riskdesk</a>
        <nav>
          {nav.map(([href, text, n, keys]) => (
            <a key={href} href={`#${href}`} className={keys.includes(section ?? "queue") || (!section && href === "/queue") ? "on" : ""}>
              <span>{text}</span>{n ? <b className="count">{n}</b> : null}
            </a>
          ))}
        </nav>
        {counts.approvals > 0 && <a className="side-note" href="#/cases">{counts.approvals} closure{counts.approvals > 1 ? "s" : ""} waiting for a lead's approval</a>}
        <p className="side-foot">Made-up customers and transactions. Data as of {b.asOf.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.</p>
      </aside>
      <div className="main">
        <header className="top">
          <span className="pill demo">{b.mode === "demo" ? "Demo: runs in your browser, changes aren't saved" : "Live"}</span>
          <label className="acting">
            Acting as
            <select value={me.name} onChange={(e) => setMe(b.actors.find((a) => a.name === e.target.value)!)} aria-label="Acting as">
              {b.actors.map((a) => <option key={a.name} value={a.name}>{a.name} ({a.role})</option>)}
            </select>
          </label>
        </header>
        <main>{page}</main>
      </div>
      {toastMsg && <div className={`toast ${toastMsg.kind}`} role="status">{toastMsg.msg}</div>}
    </div>
  );
}
