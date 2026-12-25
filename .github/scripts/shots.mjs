// Takes the README screenshots and fails if a page doesn't show what it should.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const [base, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = async (name, hash, expectText) => {
  await page.goto(`${base}/#${hash}`);
  await page.getByText(expectText).first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${name}.png` });
};

await shot("queue", "/queue", "Alert queue");
await shot("alert", "/alert/AL-0093", "How it was scored");
await shot("cases", "/cases", "Waiting for approval");
await page.goto(`${base}/#/case/CASE-0105`);
await page.getByText("A lead approves closures").waitFor();
await page.selectOption('select[aria-label="Acting as"]', "Ola Berg");
await page.getByText("Approve and close").waitFor();
await page.screenshot({ path: `${out}/approve.png` });
await shot("screening", "/screening", "Evgenia Oriol");
await shot("audit", "/audit", "Chain intact");
await page.getByRole("button", { name: /^Change entry/ }).click();
await page.getByText("Chain broken at entry").waitFor();
await page.screenshot({ path: `${out}/audit-broken.png` });
await shot("telemetry", "/telemetry", "Time to score a transaction");
await shot("rules", "/rules", "Deposits kept under the reporting threshold");

const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await phone.goto(`${base}/#/alert/AL-0093`);
await phone.getByText("Why it was flagged").waitFor();
await phone.screenshot({ path: `${out}/phone.png` });

await browser.close();
if (errors.length) { console.error(errors); process.exit(1); }
console.log("ok");
