import { useCallback, useEffect, useMemo, useState } from "react";
import type { Actor } from "@core/service.js";
import type { Backend } from "./backend";
import { AlertPage, QueuePage } from "./pages/alerts";
import { AuditPage } from "./pages/audit";
import { CasePage, CasesPage } from "./pages/cases";
import { RulesPage, TelemetryPage } from "./pages/insight";
import { ScreeningPage } from "./pages/screening";
import { Icon } from "./ui/bits";
import { Palette } from "./ui/palette";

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

  const nav: [string, string, number | null, string[], string][] = [
    ["/queue", "Alerts", counts.alerts, ["queue", "alert"], "siren"],
    ["/cases", "Cases", counts.cases, ["cases", "case"], "folder-open"],
    ["/screening", "Screening", counts.screening, ["screening"], "scan-search"],
    ["/audit", "Audit log", null, ["audit"], "shield-check"],
    ["/rules", "Rules", null, ["rules"], "sliders-horizontal"],
    ["/telemetry", "Telemetry", null, ["telemetry"], "activity"],
  ];

  return (
    <div className="shell">
      <aside className="side">
        <a className="brand" href="#/queue" aria-label="Riskdesk, alert queue"><Icon n="shield-alert" /></a>
        <nav aria-label="Sections">
          {nav.map(([href, text, n, keys, ic]) => {
            const on = keys.includes(section ?? "queue") || (!section && href === "/queue");
            return (
              <a key={href} href={`#${href}`} className={on ? "on" : ""} aria-current={on ? "page" : undefined}>
                <Icon n={ic} /><span>{text}</span>{n ? <b className="count" aria-label={`${n} waiting`}>{n}</b> : null}
              </a>
            );
          })}
        </nav>
        <p className="side-foot">Made-up data as of {b.asOf.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</p>
      </aside>
      <div className="main">
        <header className="top">
          <span className="product"><Icon n="shield-alert" sm />Riskdesk<span>fraud and AML review</span></span>
          <span className="spacer" />
          <button type="button" className="find" aria-label="Search customers, alerts and cases" onClick={() => dispatchEvent(new Event("riskdesk:palette"))} aria-keyshortcuts="Control+K Meta+K /">
            <Icon n="search" sm /><span>Search</span><kbd>Ctrl K</kbd>
          </button>
          {counts.approvals > 0 && <a className="side-note" href="#/cases" aria-label={`${counts.approvals} closure${counts.approvals > 1 ? "s" : ""} waiting for a lead`}><Icon n="clock" sm />{counts.approvals}<span className="long"> closure{counts.approvals > 1 ? "s" : ""} waiting for a lead</span></a>}
          <span className="pill demo" title="Changes aren't saved">{b.mode === "demo" ? "Demo in your browser" : "Live"}</span>
          <label className="acting">
            <Icon n="user-round" sm /><span className="vh">Acting as</span>
            <select value={me.name} onChange={(e) => setMe(b.actors.find((a) => a.name === e.target.value)!)} aria-label="Acting as">
              {b.actors.map((a) => <option key={a.name} value={a.name}>{a.name} ({a.role})</option>)}
            </select>
          </label>
        </header>
        <main>{page}</main>
      </div>
      <Palette b={b} version={version} go={go} />
      {toastMsg && <div className={`toast ${toastMsg.kind}`} role="status">{toastMsg.msg}</div>}
    </div>
  );
}
