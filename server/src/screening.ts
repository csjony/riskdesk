// Sanctions and PEP screening: fuzzy name matching against a watchlist.
//
// Names are normalised first (accents removed, case folded, titles and company suffixes
// dropped, tokens sorted), then compared with Jaro-Winkler, on the whole name and token by
// token, so "Ivanov, Dmitri A." and "dmitri ivanov" still meet. A matching date of birth
// or country raises the score; a different date of birth lowers it.

export interface ListEntry {
  id: string;
  list: string; // e.g. "Sanctions (sample)", "PEP (sample)"
  name: string;
  aliases: string[];
  kind: "person" | "entity";
  dob?: string; // YYYY-MM-DD
  country?: string;
  program?: string;
}

export interface Candidate {
  name: string;
  dob?: string;
  country?: string;
}

export interface Match {
  entry: ListEntry;
  matchedName: string;
  score: number; // 0..1
  reasons: string[];
}

const TITLES = new Set(["mr", "mrs", "ms", "dr", "prof", "sir", "sheikh", "the", "hon", "jr", "sr"]);
const SUFFIXES = new Set(["ltd", "limited", "llc", "inc", "corp", "co", "gmbh", "sa", "plc", "bv", "holdings", "group"]);

export function normalise(name: string): string[] {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !TITLES.has(t) && !SUFFIXES.has(t))
    .sort();
}

export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array<boolean>(a.length).fill(false);
  const bm = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (bm[j] || a[i] !== b[j]) continue;
      am[i] = bm[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let k = 0, transpositions = 0;
  for (let i = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Each token of the shorter name matched to its best token in the longer one. */
function tokenScore(a: string[], b: string[]): number {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (!short.length) return 0;
  const best = short.map((t) => Math.max(...long.map((u) => jaroWinkler(t, u))));
  const coverage = short.length / long.length; // "Ana Ruiz" shouldn't fully match "Ana Maria Ruiz Ortega"
  return (best.reduce((s, x) => s + x, 0) / short.length) * (0.85 + 0.15 * coverage);
}

export function compare(c: Candidate, e: ListEntry): Match {
  const cand = normalise(c.name);
  let best = { score: 0, name: e.name };
  for (const n of [e.name, ...e.aliases]) {
    const toks = normalise(n);
    const s = Math.max(jaroWinkler(cand.join(" "), toks.join(" ")), tokenScore(cand, toks));
    if (s > best.score) best = { score: s, name: n };
  }
  const reasons = [`name ${Math.round(best.score * 100)}% similar to "${best.name}"`];
  let score = best.score;
  if (c.dob && e.dob) {
    if (c.dob === e.dob) { score = Math.min(1, score + 0.05); reasons.push("same date of birth"); }
    else if (c.dob.slice(0, 4) !== e.dob.slice(0, 4)) { score -= 0.1; reasons.push("different year of birth"); }
  }
  if (c.country && e.country && c.country === e.country) { score = Math.min(1, score + 0.02); reasons.push("same country"); }
  return { entry: e, matchedName: best.name, score: +score.toFixed(3), reasons };
}

export const POTENTIAL_MATCH = 0.88;

export function screen(c: Candidate, list: ListEntry[], threshold = POTENTIAL_MATCH): Match[] {
  return list.map((e) => compare(c, e)).filter((m) => m.score >= threshold).sort((a, b) => b.score - a.score);
}
