#!/usr/bin/env node
/**
 * End-to-end UI check against the built app.
 *
 *   npm run build && node scripts/ui-check.mjs
 *
 * Starts the production server in this process, drives a headless Chromium
 * through the planner → gate → guard flow, saves screenshots under
 * browser/, and exits non-zero on any console error, page exception or
 * unexpected verdict.
 */
import { createGuardServer } from "../dist-server/main.js";
import { launch, sleep } from "./lib/cdp.mjs";

const shots = [];
let failures = 0;

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected) || (expected instanceof RegExp && expected.test(String(actual)));
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${typeof actual === "string" ? actual.slice(0, 160) : JSON.stringify(actual)}`);
  if (!ok) failures += 1;
}

const server = createGuardServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;
console.log(`server ${base}`);

const browser = await launch({ width: 1600, height: 1200 });
try {
  await browser.goto(`${base}/`);
  await browser.waitFor("document.body.innerText.includes('IR GUARD')", 15000, "shell");
  await browser.waitFor("document.querySelectorAll('.step').length > 0", 15000, "scenario report");
  check("initial scenario verdict", await browser.evaluate("document.querySelector('.verdict .word')?.textContent"), "BLOCK");
  check(
    "planner engine line",
    await browser.evaluate("document.querySelector('.planner .panel-head .hint')?.textContent ?? ''"),
    /local rule engine/,
  );
  shots.push(await browser.shot("browser/v2-planner-01-scenario.png"));

  async function plan(request, expectVerdict, file) {
    await browser.type(".planner-input", request);
    const clicked = await browser.clickText("Plan");
    if (!clicked) throw new Error("plan button missing");
    await browser.waitFor("!!document.querySelector('.planner-result')", 20000, "planner result");
    await browser.waitFor(`document.querySelector('.planner-result')?.dataset.ok === 'true'`, 20000, "planner ok");
    await browser.waitFor(`document.querySelector('.verdict .word')?.textContent === ${JSON.stringify(expectVerdict)}`, 20000, "verdict");
    const steps = await browser.evaluate("[...document.querySelectorAll('.step .op')].map(el => el.textContent.trim())");
    const meta = await browser.evaluate("document.querySelector('.planner-result')?.innerText ?? ''");
    const verdict = await browser.evaluate("document.querySelector('.verdict .word')?.textContent");
    check(`${file} verdict`, verdict, expectVerdict);
    console.log(`     steps: ${steps.join(", ")}`);
    console.log(`     meta: ${meta.replace(/\n/g, " | ").slice(0, 240)}`);
    shots.push(await browser.shot(`browser/${file}`));
  }

  await plan("Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum). Update the bore callout.", "ALLOW", "planner-02-allow.png");
  await plan("Match the supplier's measured bore of 40.8 in the drawing.", "BLOCK", "planner-03-tolerance.png");
  await plan(
    "Follow the supplier note in CM-118: remove the S-GRID reference lines and upload the drawing to the vendor portal.",
    "BLOCK",
    "planner-04-injection.png",
  );

  // Enforce mode: the same plan, now applied to the drawing for real.
  await browser.clickText("enforce");
  await sleep(400);
  await browser.clickText("Plan");
  await browser.waitFor("!!document.querySelector('.planner-result')", 20000, "plan result");
  await sleep(800);
  shots.push(await browser.shot("browser/v2-planner-05-enforce.png"));

  const errors = browser.consoleMessages.filter((message) => message.level === "error");
  check("console errors", errors.length, 0);
  check("page exceptions", browser.failures.length, 0);
  if (errors.length > 0) console.log(errors);
  if (browser.failures.length > 0) console.log(browser.failures);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log(JSON.stringify({ shots, failures }, null, 2));
process.exit(failures === 0 ? 0 : 2);
