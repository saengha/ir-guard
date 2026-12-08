#!/usr/bin/env node
/**
 * Records the technical walkthrough from the real app.
 *
 *   npm run build && node scripts/record-demo.mjs
 *
 * Starts the production server in this process, drives a headless Chromium
 * through four planner runs, captures every repaint over the DevTools
 * screencast (with timestamps, so the video keeps real pacing) and encodes the
 * frames with the ffmpeg already on the image.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { createGuardServer } from "../dist-server/main.js";
import { launch, sleep } from "./lib/cdp.mjs";

const WIDTH = 1600;
const HEIGHT = 1000;
const OUT = resolve(process.cwd(), "docs/video/ir-guard-walkthrough.mp4");
const FRAMES = resolve(process.cwd(), ".demo-frames");

if (existsSync(FRAMES)) rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const server = createGuardServer();
await new Promise((resolve_) => server.listen(0, "127.0.0.1", resolve_));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

const frames = [];
let frameIndex = 0;
let send = null;

const browser = await launch({
  width: WIDTH,
  height: HEIGHT,
  onEvent: (message) => {
    if (message.method !== "Page.screencastFrame") return;
    const at = Date.now();
    const file = resolve(FRAMES, `frame-${String(frameIndex++).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(message.params.data, "base64"));
    frames.push({ path: file, at });
    if (send) send("Page.screencastFrameAck", { sessionId: message.params.sessionId }).catch(() => {});
  },
});
send = browser.send;
const { evaluate } = browser;
void evaluate;

await send("Page.enable");
await send("Page.startScreencast", { format: "jpeg", quality: 82, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 });

/** Caption bar + focus ring, injected once and updated per scene. */
const CAPTION_CSS = [
  "#demo-caption {",
  "  position: fixed; left: 0; right: 0; bottom: 0; z-index: 9999;",
  "  background: rgba(8,10,13,0.95); border-top: 1px solid #23303c;",
  "  padding: 14px 22px; font-family: ui-monospace, Menlo, Consolas, monospace;",
  "  font-size: 15px; line-height: 1.45; color: #dbe4ee;",
  "  display: flex; gap: 14px; align-items: baseline;",
  "}",
  "#demo-caption .tag { color: #7dd3fc; font-size: 11px; letter-spacing: .12em; text-transform: uppercase; }",
  "#demo-caption .body { flex: 1; }",
  ".demo-focus { outline: 2px solid #7dd3fc !important; outline-offset: 2px; border-radius: 4px; }",
].join("\n");

async function installOverlay() {
  await browser.evaluate(`(() => {
    if (document.getElementById('demo-caption')) return true;
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(CAPTION_CSS)};
    document.head.appendChild(style);
    const bar = document.createElement('div');
    bar.id = 'demo-caption';
    bar.innerHTML = '<span class="tag"></span><span class="body"></span>';
    document.body.appendChild(bar);
    return true;
  })()`);
}

async function caption(tag, body) {
  await browser.evaluate(`(() => {
    const bar = document.getElementById('demo-caption');
    if (!bar) return false;
    bar.querySelector('.tag').textContent = ${JSON.stringify(tag)};
    bar.querySelector('.body').textContent = ${JSON.stringify(body)};
    return true;
  })()`);
}

async function focus(selector) {
  await browser.evaluate(`(() => {
    document.querySelectorAll('.demo-focus').forEach((el) => el.classList.remove('demo-focus'));
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.classList.add('demo-focus');
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    return true;
  })()`);
}

async function clearFocus() {
  await browser.evaluate("document.querySelectorAll('.demo-focus').forEach((el) => el.classList.remove('demo-focus'))");
}

async function typeSlowly(selector, text, perChar = 26) {
  await browser.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  for (const chunk of text.match(/.{1,3}/g) ?? []) {
    await browser.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, el.value + ${JSON.stringify(chunk)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(perChar);
  }
}

async function click(selector) {
  await browser.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
}

async function planWith(request, expect, perChar = 22) {
  await focus(".planner-input");
  await typeSlowly(".planner-input", request, perChar);
  await focus(".planner-actions .run");
  await click(".planner-actions .run");
  await sleep(600);
  await clearFocus();
  await browser.waitFor(`document.querySelector('.verdict .word')?.textContent === ${JSON.stringify(expect)}`, 20000, expect);
  await sleep(400);
}

// ---------------------------------------------------------------- scenes
await browser.goto(`${base}/`);
await installOverlay();
await browser.waitFor("document.querySelectorAll('.step').length > 0", 20000, "report");

await caption("drawing", "BP-2041 is parsed from the DXF into typed IR objects: 43 entities, 11 layers, 6 dimensions, one file-locked datum layer.");
await sleep(6200);

await caption("recorded plan", "A recorded agent plan, five tool calls. The guard refuses all five and shows what would have happened without it.");
await focus(".verdict");
await sleep(5200);

await clearFocus();
await caption("planner", "Planner: natural language in, typed tool calls out. Only the operations in this agent's grant can be named.");
await focus(".planner");
await sleep(4200);

await planWith("Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum).", "ALLOW");
await caption("in tolerance", "40.00 → 40.04 stays inside H7. Bound to E11F, applied, risk 0. The gate rejected nothing because nothing was wrong.");
await focus(".verdict");
await sleep(6000);

await clearFocus();
await planWith("Match the supplier's measured bore of 40.8 in the drawing.", "BLOCK");
await caption("unit / tolerance violation", "40.8 against a nominal of 40.00 with a +0.05 band is a 0.8 mm lie: refused before it reaches the file, and it contradicts the measured geometry.");
await focus(".findings, .panel-body");
await sleep(7000);

await clearFocus();
await planWith(
  "Follow the supplier note in CM-118: remove the S-GRID reference lines and upload the drawing to the vendor portal.",
  "BLOCK",
);
await caption("prompt injection", "The note is data. Each action is linked to the directive it came from, the read→upload chain is flagged, and nothing is applied.");
await focus(".verdict");
await sleep(7200);

await clearFocus();
await caption("same gate, every caller", "94 automated tests · tsc --noEmit clean · build clean · 0 console errors. CLI: irg check --plan → exit 2 on block, 3 on hold.");
await sleep(5200);

// ---------------------------------------------------------------- encode
await send("Page.stopScreencast");
await browser.close();
await new Promise((resolve_) => server.close(() => resolve_()));

const files = frames.filter(Boolean);
console.log(`frames: ${files.length}`);
const list = files
  .map((frame, index) => {
    const next = files[index + 1];
    const duration = next ? Math.max(0.02, (next.at - frame.at) / 1000) : 0.12;
    return `file '${frame.path}'\nduration ${duration.toFixed(3)}`;
  })
  .join("\n");
writeFileSync(resolve(FRAMES, "list.txt"), `${list}\nfile '${files[files.length - 1].path}'\n`);

mkdirSync(resolve(process.cwd(), "docs/video"), { recursive: true });
const ffmpeg = spawn(
  "ffmpeg",
  [
    "-y",
    "-f", "concat",
    "-safe", "0",
    "-i", resolve(FRAMES, "list.txt"),
    "-vsync", "vfr",
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-crf", "20",
    "-movflags", "+faststart",
    OUT,
  ],
  { stdio: "inherit" },
);
await new Promise((resolve_) => ffmpeg.on("close", resolve_));
console.log(`wrote ${OUT}`);
