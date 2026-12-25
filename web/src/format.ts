export const money = (n: number, cur = "EUR") => n.toLocaleString("en-GB", { style: "currency", currency: cur, maximumFractionDigits: 2 });
export const when = (d: Date) => d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
export const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const ago = (d: Date, now: Date) => {
  const h = (now.getTime() - d.getTime()) / 3_600_000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
};
export const label = (s: string) => s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
export const KIND: Record<string, string> = { deposit: "Deposit", withdrawal: "Withdrawal", transfer_out: "Transfer out", transfer_in: "Transfer in", card_charge: "Card charge" };
export const DISPOSITION: Record<string, string> = {
  false_positive: "False positive", fraud_confirmed: "Fraud confirmed", report_filed: "Suspicious activity report filed", customer_contacted: "Customer contacted",
};
