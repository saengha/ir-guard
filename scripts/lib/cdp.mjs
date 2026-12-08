/**
 * Headless Chromium over the DevTools protocol, shared by the capture scripts.
 * No test framework, no browser automation dependency: one WebSocket and the
 * protocol messages this project actually needs.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";

const CANDIDATES = [
  process.env.CHROME_PATH,
  "/workspace/tmp/pw-browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
  "/workspace/tmp/pw-browsers/chromium-1255/chrome-linux64/chrome",
].filter(Boolean);

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function launch({ width = 1600, height = 1200, onEvent } = {}) {
  const chrome = CANDIDATES.find((path) => existsSync(path));
  if (!chrome) throw new Error("no chromium binary found; set CHROME_PATH");

  const port = 9300 + Math.floor(Math.random() * 400);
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

  let page;
  for (let attempt = 0; attempt < 60 && !page; attempt += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      page = list.find((item) => item.type === "page");
    } catch {
      // devtools is not up yet
    }
    if (!page) await sleep(150);
  }
  if (!page) throw new Error(`devtools never came up\n${stderr.slice(-1500)}`);

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  const consoleMessages = [];
  const failures = [];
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
    if (message.method && typeof onEvent === "function") {
      try {
        onEvent(message);
      } catch {
        // a capture callback must never break the session
      }
    }
    if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
      consoleMessages.push({
        level: message.params.type,
        text: message.params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(" "),
      });
    }
    if (message.method === "Runtime.exceptionThrown") {
      failures.push(
        message.params.exceptionDetails.text + " " + (message.params.exceptionDetails.exception?.description ?? ""),
      );
    }
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      failures.push(message.params.entry.text);
    }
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

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };

  const waitFor = async (expression, timeoutMs = 15000, label = expression) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return true;
      await sleep(200);
    }
    throw new Error(`timed out waiting for ${label}`);
  };

  return {
    send,
    evaluate,
    waitFor,
    consoleMessages,
    failures,
    async goto(url) {
      await send("Page.navigate", { url });
      await sleep(500);
      await waitFor("(document.getElementById('root')?.children.length ?? 0) > 0", 15000, "app root");
    },
    async type(selector, text) {
      await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
        setter.call(el, ${JSON.stringify(text)});
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`);
      await sleep(150);
    },
    async clickText(text) {
      return evaluate(`(() => {
        const el = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").replace(/\\s+/g, " ").includes(${JSON.stringify(text)}));
        if (!el) return false;
        el.click();
        return true;
      })()`);
    },
    async shot(path) {
      const full = resolve(process.cwd(), path);
      const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, Buffer.from(shot.data, "base64"));
      return full;
    },
    async close() {
      socket.close();
      child.kill("SIGTERM");
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        // chromium may still hold the profile
      }
    },
  };
}
