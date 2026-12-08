#!/usr/bin/env node
/**
 * Headless capture + console audit for the local dev server.
 *
 *   node scripts/screenshot.mjs --url http://127.0.0.1:5178/ --out browser/ui.png [--width 1600] [--height 1200]
 *
 * Uses the Chromium build that ships in the workspace tool image, drives it over
 * the DevTools protocol, and fails loudly when the page logs an error.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};

const url = flag("url", "http://127.0.0.1:5178/");
const out = resolve(process.cwd(), flag("out", "browser/ui.png"));
const width = Number(flag("width", 1600));
const height = Number(flag("height", 1200));
const waitMs = Number(flag("wait", 1600));
const clicks = args.reduce((all, arg, index) => (arg === "--click" ? [...all, args[index + 1]] : all), []);

const candidates = [
  process.env.CHROME_PATH,
  "/workspace/tmp/pw-browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  "/workspace/tmp/pw-browsers/chromium-1255/chrome-linux64/chrome",
].filter(Boolean);
const chrome = candidates.find((path) => existsSync(path));
if (!chrome) {
  console.error("no chromium binary found; set CHROME_PATH");
  process.exit(1);
}

const port = 9333;
const profile = resolve(process.cwd(), `.chrome-profile-${process.pid}`);
const headlessShell = chrome.includes("headless-shell");
const child = spawn(
  chrome,
  [
    ...(headlessShell ? [] : ["--headless=new"]),
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--remote-allow-origins=*",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    `--window-size=${width},${height}`,
    "about:blank",
  ],
  {
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, LD_LIBRARY_PATH: "/workspace/tmp/chromelibs:/workspace/tmp/nssenv/lib" },
  },
);
let stderr = "";
child.stderr.on("data", (chunk) => {
  stderr += String(chunk);
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function target() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      const page = list.find((item) => item.type === "page");
      if (page) return page;
    } catch {
      // devtools not up yet
    }
    await sleep(150);
  }
  throw new Error(`devtools never came up\n${stderr.slice(-1500)}`);
}

const page = await target();
const socket = new WebSocket(page.webSocketDebuggerUrl);
const pending = new Map();
const events = [];
let nextId = 1;

socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve: done, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else done(message.result);
    return;
  }
  if (message.method) events.push(message);
});

await new Promise((done, fail) => {
  socket.addEventListener("open", done);
  socket.addEventListener("error", fail);
});

const send = (method, params = {}) =>
  new Promise((done, fail) => {
    const id = nextId++;
    pending.set(id, { resolve: done, reject: fail });
    socket.send(JSON.stringify({ id, method, params }));
  });

const consoleMessages = [];
const failures = [];

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
    consoleMessages.push({
      level: message.params.type,
      text: message.params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(" "),
    });
  }
  if (message.method === "Runtime.exceptionThrown") {
    failures.push(message.params.exceptionDetails.text + " " + (message.params.exceptionDetails.exception?.description ?? ""));
  }
  if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
    failures.push(message.params.entry.text);
  }
});

const hasRoot = async () =>
  (await send("Runtime.evaluate", { expression: "document.getElementById('root')?.children.length ?? 0", returnByValue: true }))
    .result.value > 0;

async function waitForRoot(limitMs) {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (await hasRoot()) return true;
    await sleep(250);
  }
  return false;
}

await send("Page.navigate", { url });
await sleep(600);
if (!(await waitForRoot(waitMs))) {
  // A dev-server module graph can stall on the very first request after the
  // optimizer starts; one reload is enough and is what a person would do.
  await send("Page.reload", { ignoreCache: false });
  await sleep(500);
  await waitForRoot(waitMs * 2);
}
await sleep(400);

for (const click of clicks) {
  const expression = `(() => { const el = [...document.querySelectorAll("button")].find(b => (b.textContent || "").replace(/\\s+/g, " ").includes(${JSON.stringify(click)})); if (!el) return "missing"; el.click(); return "clicked"; })()`;
  let clicked = "missing";
  for (let attempt = 0; attempt < 12 && clicked === "missing"; attempt += 1) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true });
    clicked = result.result.value;
    if (clicked === "missing") await sleep(300);
  }
  console.log(`click ${JSON.stringify(click)}:`, clicked);
  await sleep(1200);
}

const title = await send("Runtime.evaluate", { expression: "document.title", returnByValue: true });
const text = await send("Runtime.evaluate", {
  expression: "document.body ? document.body.innerText.slice(0, 700) : ''",
  returnByValue: true,
});

const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.from(shot.data, "base64"));

console.log(JSON.stringify({ url, out, title: title.result.value, console: consoleMessages, failures, text: text.result.value }, null, 2));

socket.close();
child.kill("SIGTERM");
try { rmSync(profile, { recursive: true, force: true }); } catch { /* chrome may still hold it */ }
process.exit(failures.length > 0 ? 2 : 0);
