// @vitest-environment jsdom
// Renders the console on the demo data and works a case through, as an analyst then a lead.

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { App } from "../src/App";
import { demoBackend } from "../src/backend";

const json = readFileSync(`${process.cwd()}/public/demo.json`, "utf8");
// Ids come from the demo data, so the tests don't break when the demo's story changes.
type Row = { id: string; status: string; score: number; hits: { ruleId: string }[] };
const data = JSON.parse(json) as { cases: Row[]; alerts: Row[] };
const pendingCase = data.cases.find((c) => c.status === "pending_approval")!.id;
const openAlert = data.alerts.filter((a) => a.status === "open").sort((a, b) => b.score - a.score)[0]!.id;
const takeoverAlert = data.alerts.find((a) => a.hits.some((h) => h.ruleId === "account_takeover"))!.id;
beforeEach(() => {
  globalThis.fetch = (async () => new Response(json)) as typeof fetch;
  location.hash = "";
});
afterEach(cleanup);

const mount = async () => render(<App backend={await demoBackend()} />);
const go = async (hash: string) => { location.hash = hash; window.dispatchEvent(new HashChangeEvent("hashchange")); };

it("shows the queue with reasons, highest score first, and previews the top alert", async () => {
  await mount();
  const list = await screen.findByRole("region", { name: "Alerts" });
  const items = within(list).getAllByRole("listitem");
  expect(items.length).toBeGreaterThan(10);
  const top = data.alerts.find((a) => a.id === openAlert)!;
  expect(within(items[0]!).getByText(String(top.score))).toBeTruthy();
  expect(within(items[0]!).getByText("Urgent")).toBeTruthy();
  const preview = screen.getByRole("complementary", { name: "Selected alert" });
  expect(await within(preview).findByText(new RegExp(openAlert))).toBeTruthy();
  expect(within(preview).getByText("Why it was flagged")).toBeTruthy();
});

it("an analyst can't approve a closure, a lead can", async () => {
  const user = userEvent.setup();
  await mount();
  await go("#/cases");
  await user.click(await screen.findByText(pendingCase));
  await screen.findByText("Waiting for approval", { selector: "h2" });
  expect(screen.getByText(/A lead approves closures/)).toBeTruthy();

  await user.selectOptions(screen.getByLabelText("Acting as"), "Ola Berg");
  await user.click(await screen.findByText("Approve and close"));
  await screen.findByText("Outcome", { selector: "h2" });
  expect(screen.getByText(/approved by Ola Berg/)).toBeTruthy();

  await go("#/audit");
  expect(await screen.findByText(/Chain intact/)).toBeTruthy();
});

it("opens a case from the queue, and catches a changed audit entry", async () => {
  const user = userEvent.setup();
  await mount();
  const box = await screen.findByLabelText(`Select ${openAlert}`);
  await user.click(box);
  await user.click(screen.getByText(/Open case from 1/));
  await screen.findByText("Propose an outcome");
  await user.type(screen.getByPlaceholderText(/What you found/), "Four new accounts on one phone.");
  await user.click(screen.getByText("Send for approval"));
  await screen.findByText("Waiting for approval", { selector: "h2" });

  await go("#/audit");
  await screen.findByText(/Chain intact/);
  await user.click(screen.getByText(/^Change entry/));
  await waitFor(() => expect(screen.getByText(/Chain broken at entry/)).toBeTruthy());
  expect(screen.getByText(/its contents changed after it was written/)).toBeTruthy();
});

it("screening: an analyst can't confirm a match, a lead can", async () => {
  const user = userEvent.setup();
  await mount();
  await go("#/screening");
  const card = (await screen.findByText("Evgenia Oriol", { selector: "h2" })).closest("section")!;
  await user.type(within(card as HTMLElement).getByLabelText("Reason"), "Passport matches.");
  await user.click(within(card as HTMLElement).getByText("Confirm match"));
  expect(await screen.findByText("only a lead can confirm a match")).toBeTruthy();
  await user.selectOptions(screen.getByLabelText("Acting as"), "Sam Reyes");
  await user.click(within(card as HTMLElement).getByText("Confirm match"));
  await waitFor(() => expect(within(card as HTMLElement).getByText(/Reviewed by Sam Reyes/)).toBeTruthy());
});

it("renders the rules, the telemetry and an alert's trace", async () => {
  await mount();
  await go("#/rules");
  expect(await screen.findByText("Deposits kept under the reporting threshold")).toBeTruthy();
  await go("#/telemetry");
  expect(await screen.findByText("transactions scored")).toBeTruthy();
  await go(`#/alert/${takeoverAlert}`);
  expect(await screen.findByText("How it was scored", { exact: false })).toBeTruthy();
  expect(screen.getByText("rule account_takeover")).toBeTruthy();
});
