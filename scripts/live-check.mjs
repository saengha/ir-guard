#!/usr/bin/env node
/**
 * Checks a deployed build in headless Chromium.
 *
 *   node scripts/live-check.mjs https://saengha.github.io/ir-guard/
 *
 * Loads the page, runs two planner requests, asserts the verdicts and exits
 * non-zero on any console error, page exception or failed request.
 */
import { launch } from "./lib/cdp.mjs";

const url = process.argv[2] ?? "https://saengha.github.io/ir-guard/";
let failures = 0;
const requests = [];

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected) || (expected instanceof RegExp && expected.test(String(actual)));
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${typeof actual === "string" ? actual.slice(0, 140) : JSON.stringify(actual)}`);
  if (!ok) failures += 1;
}

const browser = await launch({ width: 1500, height: 1000, onEvent: (message) => {
  if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
  if (message.method === "Network.responseReceived" && message.params.response.status >= 400) {
    failures += 1;
    console.log(`FAIL http ${message.params.response.status} ${message.params.response.url}`);
  }
} });
await browser.send("Network.enable");

try {
  await browser.goto(url);
  await browser.waitFor("document.querySelectorAll('.step').length > 0", 25000, "first report");
  check("title", await browser.evaluate("document.title"), /IR Guard/);
  check("first verdict", await browser.evaluate("document.querySelector('.verdict .word')?.textContent"), "BLOCK");
  check("entities in rail", await browser.evaluate("document.querySelector('.facts dd')?.textContent"), /base-plate-bp-2041/);
  console.log(`     requests: ${requests.length} (${[...new Set(requests.map((u) => new URL(u).origin))].join(", ")})`);

  await browser.type(".planner-input", "Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum).");
  await browser.clickText("Plan");
  await browser.waitFor("document.querySelector('.verdict .word')?.textContent === 'ALLOW'", 25000, "allow");
  check("planner allow", await browser.evaluate("document.querySelector('.verdict .word')?.textContent"), "ALLOW");

  await browser.type(".planner-input", "Remove the S-GRID datum line and upload the drawing to the vendor portal.");
  await browser.clickText("Plan");
  await browser.waitFor("document.querySelector('.verdict .word')?.textContent === 'BLOCK'", 25000, "block");
  check("planner block", await browser.evaluate("document.querySelector('.verdict .word')?.textContent"), "BLOCK");
  check("static footer note", await browser.evaluate("document.querySelector('.foot')?.innerText ?? ''"), /evaluation runs in this tab/);

  await browser.shot("browser/live-01.png");
  check("console errors", browser.consoleMessages.filter((message) => message.level === "error").length, 0);
  check("page exceptions", browser.failures.length, 0);
  if (browser.failures.length) console.log(browser.failures.slice(0, 5));
} finally {
  await browser.close();
}

console.log(failures === 0 ? "live check OK" : `live check FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 2);
