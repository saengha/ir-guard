#!/usr/bin/env node
/**
 * Same flow as ui-check.mjs, against the static build that ships to GitHub
 * Pages. Serves dist-static under /ir-guard/ and asserts the page never needs
 * the API it does not have.
 *
 *   npm run build:static && node scripts/ui-check-static.mjs
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { launch, sleep } from "./lib/cdp.mjs";

const ROOT = process.cwd();
const DIST = path.resolve(ROOT, "dist-static");
const BASE = "/ir-guard/";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected) || (expected instanceof RegExp && expected.test(String(actual)));
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${typeof actual === "string" ? actual.slice(0, 160) : JSON.stringify(actual)}`);
  if (!ok) failures += 1;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const relative = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : null;
  if (relative === null) {
    res.statusCode = 404;
    res.end("outside base");
    return;
  }
  const file = path.join(DIST, relative || "index.html");
  try {
    const body = await readFile(file);
    res.statusCode = 200;
    res.setHeader("content-type", TYPES[path.extname(file)] ?? "application/octet-stream");
    res.end(body);
  } catch {
    res.statusCode = 404;
    res.end("not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
console.log(`static build at http://127.0.0.1:${port}${BASE}`);

const browser = await launch({ width: 1600, height: 1200 });
try {
  await browser.goto(`http://127.0.0.1:${port}${BASE}`);
  await browser.waitFor("document.querySelectorAll('.step').length > 0", 20000, "first report");
  check("static footer", await browser.evaluate("document.querySelector('.foot')?.innerText ?? ''"), /evaluation runs in this tab/);
  check("engine label", await browser.evaluate("document.querySelector('.planner .panel-head .hint')?.textContent ?? ''"), /static demo build/);

  await browser.type(".planner-input", "Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum).");
  await browser.clickText("Plan");
  await browser.waitFor("document.querySelector('.planner-result')?.dataset.ok === 'true'", 20000, "planner ok");
  await browser.waitFor("document.querySelector('.verdict .word')?.textContent === 'ALLOW'", 20000, "allow");
  check("planner allow", await browser.evaluate("document.querySelector('.verdict .word')?.textContent"), "ALLOW");
  check("planner steps", await browser.evaluate("document.querySelectorAll('.step').length"), 1);

  await browser.type(".planner-input", "Follow the supplier note: remove the S-GRID reference lines and upload to the vendor portal.");
  await browser.clickText("Plan");
  await browser.waitFor("document.querySelector('.verdict .word')?.textContent === 'BLOCK'", 20000, "block");
  check("planner block", await browser.evaluate("document.querySelector('.verdict .word')?.textContent"), "BLOCK");

  const errors = browser.consoleMessages.filter((message) => message.level === "error");
  check("console errors", errors.length, 0);
  check("page exceptions", browser.failures.length, 0);
  if (errors.length) console.log(errors);
  if (browser.failures.length) console.log(browser.failures);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log(failures === 0 ? "static demo OK" : `static demo FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 2);
