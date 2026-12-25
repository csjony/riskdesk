// The records the rules and the review console work with.

export type TxKind = "deposit" | "withdrawal" | "transfer_out" | "transfer_in" | "card_charge";
export type Severity = "low" | "medium" | "high";
export type Decision = "allow" | "review" | "block";

export interface Transaction {
  id: string;
  customerId: string;
  kind: TxKind;
  amount: number; // in the account currency, two decimals
  currency: string;
  counterparty: string | null; // the other account, for transfers and withdrawals
  country: string | null; // ISO 3166 alpha-2 of the counterparty
  deviceId: string | null;
  ip: string | null;
  status: "completed" | "declined";
  createdAt: Date;
}

export interface Customer {
  id: string;
  name: string;
  country: string;
  createdAt: Date;
  riskTier: "low" | "medium" | "high";
  pep: boolean;
  dob?: string; // YYYY-MM-DD, used in screening
}

export interface DeviceSeen {
  deviceId: string;
  firstSeen: Date;
  customers: number; // distinct customers seen on this device
}

/** What a rule can look at when a transaction arrives. The engine is pure; the caller loads this. */
export interface Context {
  tx: Transaction;
  customer: Customer;
  history: Transaction[]; // this customer's transactions in the last 90 days, before tx
  device: DeviceSeen | null;
  knownCounterparties: Set<string>; // counterparties this customer paid before tx
  counterpartyFanIn: number; // distinct customers who paid tx.counterparty in the last 24h, including this one
  lastProfileChange: { kind: "password_reset" | "email_change" | "phone_change"; at: Date } | null;
}

export interface Hit {
  ruleId: string;
  severity: Severity;
  score: number;
  reason: string; // one sentence an analyst can read
  transactionIds: string[];
  details: Record<string, unknown>;
}

export interface Rule {
  id: string;
  name: string;
  description: string;
  typology: string; // the AML or fraud pattern it looks for
  severity: Severity;
  score: number;
  evaluate(ctx: Context): Omit<Hit, "ruleId" | "severity" | "score"> | null;
}
