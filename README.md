<div align="center">

# Riskdesk

**Fraud and anti-money-laundering review: transaction monitoring with reasons, sanctions screening, cases with four-eyes approval and a tamper-evident audit log, traced end to end with OpenTelemetry.**

<p><a href="https://csjony.github.io/riskdesk/"><img alt="Review console demo" src="https://img.shields.io/badge/Console-see%20it%20run-1e293b?style=for-the-badge"></a></p>

<p><a href="https://github.com/csjony/riskdesk/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/csjony/riskdesk/actions/workflows/ci.yml/badge.svg"></a>
<a href="https://github.com/csjony/riskdesk/actions/workflows/pages.yml"><img alt="Demo site build" src="https://github.com/csjony/riskdesk/actions/workflows/pages.yml/badge.svg"></a><br>
<img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white">
<img alt="Node.js" src="https://img.shields.io/badge/Node.js-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white">
<img alt="Fastify" src="https://img.shields.io/badge/Fastify-000000?style=flat-square&logo=fastify&logoColor=white">
<img alt="React" src="https://img.shields.io/badge/React-149ECA?style=flat-square&logo=react&logoColor=white">
<img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white">
<img alt="OpenTelemetry" src="https://img.shields.io/badge/OpenTelemetry-425CC7?style=flat-square&logo=opentelemetry&logoColor=white">
<img alt="Jaeger" src="https://img.shields.io/badge/Jaeger-66CFE3?style=flat-square&logo=jaeger&logoColor=black">
<img alt="Prometheus" src="https://img.shields.io/badge/Prometheus-E6522C?style=flat-square&logo=prometheus&logoColor=white">
<img alt="license MIT" src="https://img.shields.io/badge/license%20MIT-64748b?style=flat-square"></p>

</div>

> Portfolio project, built with AI-assisted engineering. Every customer, transaction and watchlist entry in it is made up, and the thresholds are examples, not compliance advice.

![Riskdesk walkthrough: the alert queue, an alert with its reasons and trace, a lead approving a closure, sanctions screening and the audit chain catching a changed entry](docs/walkthrough.gif)

A payments system calls Riskdesk for every transaction and gets back allow, review or block within milliseconds. Each rule looks for one known pattern (structuring, mule accounts, account takeover, card testing, shared devices) and explains a hit in a sentence an analyst can act on. Analysts group alerts into cases, a different lead has to approve every closure, and each step goes into an append-only log where every entry carries the hash of the one before it.

The [demo console](https://csjony.github.io/riskdesk/) runs the real rules and workflow in your browser on four weeks of made-up activity for 95 customers, with eighteen fraud and laundering patterns planted in ordinary spending. Switch between analysts and leads at the top to see what each may do.

## For reviewers

**What it shows, in 30 seconds**

- Fraud and AML as an engineering problem: explainable rules over a customer's context (90-day history, the device's other users, the payee's other payers), with everything about other customers counted in the database on indexes built for exactly those queries.
- The cases a payments system really meets: a retried request gets its first answer, one customer's payments are scored in turn so a pattern can't slip through by arriving all at once, and a payment that was stopped doesn't make its payee a trusted one.
- Controls a regulator expects, enforced in code and in the database: maker-checker closures (a `CHECK` constraint refuses a case approved by its proposer, or never proposed), lead-only confirmation of sanctions matches, a reason on every decision, and an audit log the database won't let anyone edit.
- Sanctions and PEP screening that survives how names really arrive: accents, Cyrillic and Greek, transliterations, reordered names, titles and company suffixes, with date of birth and country moving the score. A name in a script it can't read goes to a person, never to "clear".
- Observability you can see working: a span per rule, a decision on every trace, scoring latency and rule-hit metrics, and a CI job that starts the stack and checks the trace reached Jaeger and the metrics reached Prometheus.

**Code worth reading**

| File | Why |
| --- | --- |
| [`server/src/rules/index.ts`](server/src/rules/index.ts) | Ten rules, each a typology with a one-sentence explanation |
| [`server/src/service.ts`](server/src/service.ts) | The workflow: alerts, cases, maker-checker, screening review, audit in the same transaction |
| [`server/src/screening.ts`](server/src/screening.ts) | Name normalisation and Jaro-Winkler matching, whole-name and token by token |
| [`server/src/audit.ts`](server/src/audit.ts) | The hash chain and its verifier, shared by the server and the browser |
| [`server/migrations`](server/migrations) | Indexes for the context queries, the four-eyes constraint, the append-only triggers |
| [`server/src/pg-repo.ts`](server/src/pg-repo.ts) | Context loading, row locks, and audit appends serialised with an advisory lock |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | The `observability` job: compose up, score, then query Jaeger and Prometheus |

## What it catches

| Rule | Pattern | Typology |
| --- | --- | --- |
| Deposits kept under the reporting threshold | 3+ deposits at 80 to 100% of 10,000 within 72 hours | AML: structuring |
| Money out soon after it came in | 80% of the last two hours' deposits sent on | AML: pass-through or mule account |
| Many customers paying the same account | 5+ customers paying one payee in 24 hours | Mule collection account, scam victims |
| Profile changed, then money sent to someone new | Password, email or phone change, then a new payee within a day | Fraud: account takeover |
| Large payment from a new device | 2,000+ from a device first seen under 24 hours ago | Fraud: account takeover |
| Small card charges, many declined | 5+ charges under 5.00 in 15 minutes, 3+ declined | Fraud: card testing |
| Device shared across accounts | One device used by 3+ customers | Abuse: multi-accounting, synthetic identities |
| Payment to a high-risk jurisdiction | Destination on the team's list | AML and sanctions |
| Unusually many transactions | 6+ payments in 10 minutes or 15 in an hour | Bots, takeover |
| Dormant account, then a large payment | 60 idle days, then 10 times the usual amount | AML: dormant reactivation |

Scores add up: 40 sends a transaction to review and 80 blocks it, and a high-risk customer adds 15. Thresholds are in euros; other currencies are converted with `RISKDESK_RATES`, and one without a rate is refused. A rule that throws is recorded and the others still run, but the payment goes to review, because nobody can say it was clean.

## The workflow

1. **Alert.** The API scores the transaction and, at 40 or more, raises an alert with each rule's reason and the transactions behind it.
2. **Case.** An analyst groups one customer's alerts into a case. Priority comes from the top score, and so does the deadline: a day for high, three for medium, a week for low.
3. **Proposal.** The analyst records what they found and proposes an outcome: false positive, fraud confirmed, report filed or customer contacted, always with a reason.
4. **Approval.** A lead who didn't propose it approves, or sends it back saying what's missing. The application checks this, and the database checks it again.
5. **Screening.** Customers are screened at onboarding and when their name, date of birth or country changes. While a sanctions match is open, their payments go to review. Only a lead can confirm one; from then on every payment is blocked, until another lead lifts the freeze. A confirmed politically exposed person isn't stopped but becomes a high-risk customer.

Every step is an audit entry written in the same transaction as the change, so a failed change leaves no entry and a written entry always has its change.

## Run it

```bash
docker compose up --build
# API on :8080, Jaeger on :16686, Prometheus on :9090
curl -s -X PUT localhost:8080/v1/customers/c1 -H 'authorization: Bearer local-ingest-token' -H 'content-type: application/json' \
  -d '{"name":"Ana Ruiz","country":"ES"}'
# {"id":"c1","riskTier":"low","screening":"clear"}
for a in 9400 9700 9900; do
  curl -s localhost:8080/v1/transactions -H 'authorization: Bearer local-ingest-token' -H 'content-type: application/json' \
    -d "{\"id\":\"t$a\",\"customerId\":\"c1\",\"kind\":\"deposit\",\"amount\":$a,\"currency\":\"EUR\"}"
done
# the third answers {"decision":"review","score":60,...,"rules":[{"id":"structuring","reason":"3 deposits just under 10,000.00 in 72 hours, 29,000.00 in all."}]}
```

The console on your machine: `cd server && npm ci && npm run demo -- ../web/public/demo.json`, then `cd ../web && npm ci && npm run dev`.

### API

| Method and path | Who | Does |
| --- | --- | --- |
| `PUT /v1/customers/:id` | ingest token | Adds or updates a customer, and screens a new name |
| `POST /v1/customers/:id/profile-changes` | ingest token | A password, email or phone change, for the takeover rule |
| `POST /v1/transactions` | ingest token | Scores and stores a transaction; answers the decision, score, reasons and any hold. The same id again gets the same answer |
| `GET /v1/alerts`, `GET /v1/alerts/:id` | analyst, lead | The queue, and an alert with its transactions |
| `POST /v1/cases` | analyst, lead | Opens a case from one customer's open alerts |
| `POST /v1/cases/:id/notes`, `/assign`, `/propose` | analyst, lead | Works the case |
| `POST /v1/cases/:id/decision` | lead, not the proposer | Approves the closure or sends it back |
| `POST /v1/customers/:id/screen`, `POST /v1/screenings/:id/review` | analyst, lead (confirm: lead) | Screening and its review |
| `POST /v1/customers/:id/unfreeze` | lead, not the one who confirmed | Lifts a freeze |
| `GET /v1/audit`, `GET /v1/audit/verify` | analyst, lead | The log, and a check of the whole chain. It answers with the last entry's number and hash; note them elsewhere and send them back as `?seq=&hash=`, and a log cut short or rewritten since then is caught too |

Callers send a bearer token; the server holds only SHA-256 hashes, configured as `RISKDESK_TOKENS=name:role:hash,...`, and compares them in constant time. Request bodies are validated with Zod, and the authorization header is redacted from logs.

## Observability

`server/src/otel.ts` starts the OpenTelemetry Node SDK before the app, so HTTP, Fastify and `pg` are traced automatically, and the engine adds its own spans: `ingest transaction` (with the score, decision and rules hit as attributes), `load context`, and `rule <id>` for each rule. Metrics:

| Metric | Type | Labels |
| --- | --- | --- |
| `riskdesk.transactions.scored` | counter | `decision` |
| `riskdesk.rule.hits` | counter | `rule` |
| `riskdesk.rule.errors` | counter | `rule` |
| `riskdesk.scoring.duration` | histogram, ms | |
| `riskdesk.cases.closed` | counter | `disposition` |

The compose stack sends them through an OpenTelemetry Collector to Jaeger and Prometheus. [`ops/alerts.yml`](ops/alerts.yml) has alerting rules for slow scoring, a jump in the review rate, a rule that throws and a rule that has gone silent for a week. With `OTEL_EXPORTER_OTLP_ENDPOINT` unset, telemetry is off.

## Tests

```bash
cd server && npm test                                    # rules, screening, audit, workflow, API
TEST_DATABASE_URL=postgres://... npm test               # the workflow again on PostgreSQL, plus database-only checks
cd ../web && npm test                                    # the console, rendered on the demo data
```

The workflow tests run on both stores, so the in-memory store and PostgreSQL behave the same. They cover retries, payments and analysts arriving at the same moment, and a freeze from match to lifting. The PostgreSQL-only tests show the audit table refusing updates, deletes and truncation, the chain staying intact under 20 concurrent appends, and the database refusing a closure without a proposal and a second person. The console tests work a case through as an analyst and then a lead, and change an audit entry to check the verifier catches it. CI also opens every page at desktop and phone width and fails if axe finds a serious or critical accessibility issue.

## Layout

```
server/
  src/rules/       the rules
  src/engine.ts    scoring, a span per rule
  src/screening.ts sanctions and PEP matching
  src/service.ts   alerts, cases, approvals, screening review
  src/audit.ts     the hash chain (sha256.ts runs in Node and the browser)
  src/repo.ts      storage interface; memory-repo.ts and pg-repo.ts
  src/app.ts       the API (Fastify, Zod)
  src/otel.ts      OpenTelemetry setup
  migrations/      the schema
  data/            the made-up watchlist
  scripts/build-demo.ts  the demo data
web/               the review console (React, Vite)
ops/               collector, Prometheus and alert rules
```

## Known limits

- A payment that arrives late is scored on what was known at its own time, and the payments after it aren't scored again.
- Payments of different customers are scored in parallel, so the fifth payer of a mule account can be missed if all five pay within the same few milliseconds; the sixth is caught.
- Screening compares against the whole list in memory, which suits tens of thousands of entries, not millions.

## What I'd add next

- Rules as data, versioned, with a backtest that replays history before a threshold change goes live
- Network analysis across shared devices, payees and IPs, to surface rings rather than single accounts
- A feedback loop: case outcomes as labels for a model that ranks the queue, with the rules kept as explanations
- Ongoing screening when the list changes, and the official list formats (UN, OFAC, EU) instead of the sample file
