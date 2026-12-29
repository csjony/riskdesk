import { useEffect, useMemo, useRef, useState } from "react";
import type { Alert, Case } from "@core/repo.js";
import type { Customer } from "@core/types.js";
import type { Backend } from "../backend";
import { Icon } from "./bits";

/**
 * Jump anywhere from the keyboard: Ctrl+K or ⌘K (or "/") opens it, typing narrows customers, alerts, cases
 * and pages, the arrow keys move and Enter opens. Every word typed has to match, in any order.
 */
interface Item { kind: "Page" | "Alert" | "Case" | "Customer"; title: string; sub: string; go: string; icon: string; words: string }

const PAGES: [string, string, string][] = [
  ["Alert queue", "/queue", "siren"], ["Cases", "/cases", "folder-open"], ["Sanctions screening", "/screening", "scan-search"],
  ["Audit log", "/audit", "shield-check"], ["Rules", "/rules", "sliders-horizontal"], ["Telemetry", "/telemetry", "activity"],
];

export function Palette({ b, version, go }: { b: Backend; version: number; go: (p: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [data, setData] = useState<{ alerts: Alert[]; cases: Case[]; people: Map<string, Customer> } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]");
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) { e.preventDefault(); setOpen((o) => !o); }
    };
    const onOpen = () => setOpen(true);
    addEventListener("keydown", onKey);
    addEventListener("riskdesk:palette", onOpen);
    return () => { removeEventListener("keydown", onKey); removeEventListener("riskdesk:palette", onOpen); };
  }, []);
  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement as HTMLElement | null;
    setQ(""); setAt(0);
    Promise.all([b.alerts(), b.cases(), b.customers()]).then(([alerts, cases, people]) => setData({ alerts, cases, people }));
    requestAnimationFrame(() => input.current?.focus());
    return () => back.current?.focus?.();
  }, [open, b, version]);

  const items = useMemo<Item[]>(() => {
    if (!data) return [];
    const name = (id: string) => data.people.get(id)?.name ?? id;
    const out: Item[] = PAGES.map(([title, path, icon]) => ({ kind: "Page", title, sub: "Go to", go: path, icon, words: title }));
    for (const c of data.people.values()) {
      const first = data.alerts.find((a) => a.customerId === c.id);
      if (first) out.push({ kind: "Customer", title: c.name, sub: `${c.id} · latest alert ${first.id}`, go: `/alert/${first.id}`, icon: "user-round", words: `${c.name} ${c.id}` });
    }
    for (const a of data.alerts) out.push({ kind: "Alert", title: `${a.id} · ${name(a.customerId)}`, sub: a.hits[0]?.reason ?? "", go: `/alert/${a.id}`, icon: "siren", words: `${a.id} ${name(a.customerId)} ${a.hits.map((h) => h.reason).join(" ")} score ${a.score}` });
    for (const c of data.cases) out.push({ kind: "Case", title: `${c.id} · ${name(c.customerId)}`, sub: c.status.replace("_", " "), go: `/case/${c.id}`, icon: "folder-open", words: `${c.id} ${name(c.customerId)} ${c.status}` });
    return out;
  }, [data]);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = (words.length ? items.filter((i) => words.every((w) => i.words.toLowerCase().includes(w))) : items.filter((i) => i.kind === "Page")).slice(0, 9);
  const pick = (i: Item | undefined) => { if (!i) return; setOpen(false); go(i.go); };

  if (!open) return null;
  return (
    <div className="pal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="pal" role="dialog" aria-modal="true" aria-label="Search and jump">
        <div className="pal-in">
          <Icon n="search" />
          <input
            ref={input} value={q} placeholder="Search customers, alerts, cases or pages"
            role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant={hits[at] ? `pal-${at}` : undefined}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setAt((x) => Math.min(hits.length - 1, x + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setAt((x) => Math.max(0, x - 1)); }
              else if (e.key === "Enter") { e.preventDefault(); pick(hits[at]); }
              else if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul id="pal-list" role="listbox" className="pal-list">
          {hits.map((i, n) => (
            <li key={`${i.kind}${i.go}${i.title}`} id={`pal-${n}`} role="option" aria-selected={n === at} className={n === at ? "on" : ""}
              onMouseEnter={() => setAt(n)} onClick={() => pick(i)}>
              <Icon n={i.icon} sm /><span className="pal-t"><b>{i.title}</b><small>{i.sub}</small></span><em>{i.kind}</em>
            </li>
          ))}
          {!hits.length && <li className="pal-none">Nothing matches “{q}”.</li>}
        </ul>
        <p className="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>/</kbd> or <kbd>Ctrl K</kbd> to open this anywhere</span></p>
      </div>
    </div>
  );
}
