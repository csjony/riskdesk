import { useEffect, useState } from "react";
import type { Screening } from "@core/repo.js";
import type { Customer } from "@core/types.js";
import type { PageProps } from "../App";
import { day } from "../format";
import { Card, Empty, Status } from "../ui/bits";

export function ScreeningPage({ b, me, version, refresh, toast }: PageProps) {
  const [list, setList] = useState<Screening[] | null>(null);
  const [people, setPeople] = useState<Map<string, Customer>>(new Map());
  const [why, setWhy] = useState<Record<string, string>>({});
  useEffect(() => { b.screenings().then(setList); b.customers().then(setPeople); }, [b, version]);
  if (!list) return null;
  const hits = list.filter((s) => s.matches.length || s.note).sort((x, y) => (x.status === "potential_match" ? -1 : 1) - (y.status === "potential_match" ? -1 : 1));
  const review = async (s: Screening, outcome: "confirmed" | "dismissed") => {
    try { await b.reviewScreening(s.id, me, outcome, why[s.id] ?? ""); toast(outcome === "confirmed" ? "Match confirmed" : "Match dismissed"); refresh(); }
    catch (e) { toast((e as Error).message, "error"); }
  };
  return (
    <>
      <div className="page-head">
        <h1>Sanctions and PEP screening</h1>
        <p>{list.length} customers screened against a sample sanctions list and a sample list of politically exposed people. Names are compared after removing accents, titles and company suffixes, in any order, with Jaro-Winkler similarity; date of birth and country move the score. While a sanctions match is open, the customer's payments go to review.</p>
      </div>
      {!hits.length ? <Empty>No matches.</Empty> : hits.map((s) => {
        const c = people.get(s.customerId);
        return (
          <Card key={s.id} title={c?.name ?? s.customerId} aside={<Status s={s.status} />}>
            <p className="muted">{s.customerId} · {c?.country}{c?.dob ? ` · born ${c.dob}` : ""} · screened {day(s.at)}</p>
            {c?.frozen && <p className="muted"><b>Frozen</b> by {c.frozen.by} on {day(c.frozen.at)}: every payment is blocked until another lead lifts it.</p>}
            {s.note && <p>{s.note}</p>}
            {s.matches.map((m) => (
              <div className="match" key={m.entry.id}>
                <div className="meter" role="img" aria-label={`${Math.round(m.score * 100)}% match`}><span style={{ width: `${m.score * 100}%` }} /></div>
                <div>
                  <b>{m.entry.name}</b> <span className="tag">{m.entry.list}</span> <span className="tag">{m.entry.id}</span>
                  <p>{m.reasons.join("; ")}.</p>
                  <small>{[m.entry.kind, m.entry.dob && `born ${m.entry.dob}`, m.entry.country, m.entry.program].filter(Boolean).join(" · ")}{m.entry.aliases.length ? ` · also known as ${m.entry.aliases.join(", ")}` : ""}</small>
                </div>
              </div>
            ))}
            {s.status === "potential_match" ? (
              <div className="review">
                <textarea rows={2} placeholder="What you checked: documents, date of birth, nationality" value={why[s.id] ?? ""} onChange={(e) => setWhy({ ...why, [s.id]: e.target.value })} aria-label="Reason" />
                <div>
                  <button disabled={!why[s.id]?.trim()} onClick={() => review(s, "dismissed")}>Not the same person</button>
                  <button className="danger" disabled={!why[s.id]?.trim()} onClick={() => review(s, "confirmed")} title={me.role !== "lead" ? "Only a lead can confirm" : ""}>Confirm match</button>
                </div>
                {me.role !== "lead" && <p className="hint">Confirming a match needs a lead{s.matches.every((m) => m.entry.list.startsWith("PEP")) ? ", because it marks the customer as high risk" : ", because it blocks every payment the customer makes"}.</p>}
              </div>
            ) : <p className="muted">Reviewed by {s.reviewedBy}.</p>}
          </Card>
        );
      })}
    </>
  );
}
