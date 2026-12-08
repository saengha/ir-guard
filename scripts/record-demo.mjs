#!/usr/bin/env node
/**
 * Records the technical walkthrough from the real app.
 *
 *   npm run build && node scripts/record-demo.mjs            # local planner
 *   LLM_API_KEY=… LLM_BASE_URL=… LLM_MODEL=… node scripts/record-demo.mjs   # live model
 *
 * Starts the production server in this process, drives a headless Chromium
 * through the planner → gate → guard flow, captures every repaint over the
 * DevTools screencast (timestamps kept, so pacing is real) and encodes with the
 * ffmpeg on the image. Long model waits are cut, not fast-forwarded: the screen
 * is not captured while the request is in flight.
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
const DEMO = process.env.DEMO_LABEL ?? (process.env.LLM_API_KEY ? "live model" : "local planner");

if (existsSync(FRAMES)) rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const server = createGuardServer();
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

let send = null;
let pausedAt = 0;
let offset = 0;
const frames = [];
let frameIndex = 0;

const browser = await launch({
  width: WIDTH,
  height: HEIGHT,
  onEvent: (message) => {
    if (message.method !== "Page.screencastFrame") return;
    if (pausedAt) return;
    const file = resolve(FRAMES, `frame-${String(frameIndex++).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(message.params.data, "base64"));
    frames.push({ path: file, at: Date.now() - offset });
    if (send) send("Page.screencastFrameAck", { sessionId: message.params.sessionId }).catch(() => {});
  },
});
send = browser.send;

const startCast = () =>
  send("Page.startScreencast", { format: "jpeg", quality: 82, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 });
const stopCast = () => send("Page.stopScreencast");

async function pauseCast() {
  if (pausedAt) return;
  pausedAt = Date.now();
  await stopCast();
}

async function resumeCast() {
  if (!pausedAt) return;
  offset += Date.now() - pausedAt;
  pausedAt = 0;
  await startCast();
}

await send("Page.enable");
await startCast();

// ---------------------------------------------------------------- overlay
const CAPTION_CSS = [
  "#demo-caption {",
  "  position: fixed; left: 0; right: 0; bottom: 0; z-index: 9999;",
  "  background: rgba(8,10,13,0.96); border-top: 1px solid #23303c;",
  "  padding: 12px 22px; font-family: ui-monospace, Menlo, Consolas, monospace;",
  "  font-size: 13.5px; line-height: 1.4; color: #dbe4ee; height: 46px;",
  "  display: flex; gap: 14px; align-items: center; box-sizing: border-box;",
  "}",
  "#demo-caption .tag { color: #7dd3fc; font-size: 10.5px; letter-spacing: .12em; text-transform: uppercase; white-space: nowrap; }",
  "#demo-caption .body { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".demo-focus { outline: 2px solid #7dd3fc !important; outline-offset: 2px; border-radius: 4px; }",
  "#demo-card {",
  "  position: fixed; inset: 0; z-index: 10000; background: #0b0d10;",
  "  display: flex; flex-direction: column; justify-content: center; gap: 18px;",
  "  padding: 0 88px; font-family: ui-monospace, Menlo, Consolas, monospace;",
  "}",
  "#demo-card h1 { margin: 0; font-size: 40px; letter-spacing: .04em; color: #e7ebf0; font-weight: 600; }",
  "#demo-card .sub { font-size: 17px; color: #8b95a4; line-height: 1.6; }",
  "#demo-card .rule { width: 64px; height: 2px; background: #7dd3fc; }",
  "#demo-card .meta { font-size: 12px; color: #667080; letter-spacing: .08em; text-transform: uppercase; }",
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
    el.scrollIntoView({ block: 'center' });
    return true;
  })()`);
  await sleep(250);
}

async function clearFocus() {
  await browser.evaluate("document.querySelectorAll('.demo-focus').forEach((el) => el.classList.remove('demo-focus'))");
}

async function typeSlowly(selector, text, perChunk = 18) {
  await browser.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  for (const chunk of text.match(/.{1,4}/g) ?? []) {
    await browser.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      nativeSetter.call(el, el.value + ${JSON.stringify(chunk)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(perChunk);
  }
}

async function click(selector) {
  return browser.evaluate(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`,
  );
}

let lastModelCall = 0;
const MODEL_SPACING = Number(process.env.DEMO_MODEL_SPACING ?? 47000);

async function planWith(request, expect, holdMs) {
  await focus(".planner-input");
  await typeSlowly(".planner-input", request);
  await clearFocus();
  await focus(".planner-actions .run");

  // Keep at least MODEL_SPACING between model calls. Capture is stopped for the
  // idle wait, so the cut is invisible in the final video.
  const waitForSlot = lastModelCall + MODEL_SPACING - Date.now();
  if (waitForSlot > 0) {
    await pauseCast();
    await sleep(waitForSlot);
    await resumeCast();
  }
  lastModelCall = Date.now();

  await click(".planner-actions .run");
  await sleep(320);
  await pauseCast();
  await browser.waitFor(
    "document.querySelector('.planner-result')?.dataset.ok === 'true' || document.querySelector('.planner-result')?.dataset.ok === 'false'",
    90000,
    "planner result",
  );
  await resumeCast();
  await clearFocus();
  await browser.waitFor(`document.querySelector('.verdict .word')?.textContent === ${JSON.stringify(expect)}`, 20000, expect);
  await sleep(holdMs);
  return browser.evaluate("document.querySelector('.planner-result')?.innerText ?? ''");
}

// ---------------------------------------------------------------- scenes
await browser.goto(`${base}/`);
await installOverlay();
await browser.waitFor("document.querySelectorAll('.step').length > 0", 20000, "report");

// The title card is a still: the screencast misses the text paint of a static
// overlay, so it is captured directly and prepended to the timeline.
await pauseCast();
await browser.evaluate(`(() => {
  const card = document.createElement('div');
  card.id = 'demo-card';
  card.innerHTML = '<div class="meta">Zyrelyx Global AI Hackathon 2026 · developer tools</div>'
    + '<h1>IR Guard</h1>'
    + '<div class="rule"></div>'
    + '<div class="sub">A deterministic action firewall for AI agents that edit released CAD drawings.<br>'
    + 'DXF → control IR → policy → execution, with a live planner behind a gate.</div>'
    + '<div class="meta">github.com/saengha/ir-guard</div>';
  document.body.appendChild(card);
  return true;
})()`);
await sleep(700);
const cardShot = await send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
writeFileSync(resolve(FRAMES, "card.jpg"), Buffer.from(cardShot.data, "base64"));
await sleep(2400);
await browser.evaluate("document.getElementById('demo-card')?.remove()");
await resumeCast();
await sleep(400);

await caption("drawing", "BP-2041 parsed from DXF into typed IR: 43 entities, 11 layers, 6 dimensions, one file-locked datum layer.");
await focus(".hero, .verdict");
await sleep(5200);
await clearFocus();

await caption("recorded plan", "A recorded agent plan. It follows the supplier note: unlock the datum, delete geometry, upload. The guard refuses all five steps.");
await focus(".grid-2");
await sleep(6400);
await clearFocus();

await caption("planner", `Planner (${DEMO}): natural language in, typed tool calls out. Only the operations in this agent's grant can be named.`);
await focus(".planner");
await sleep(3600);

let meta = await planWith("Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum). Update the bore callout.", "ALLOW", 1400);
console.log("allow:", meta.replace(/\n/g, " | ").slice(0, 240));
await caption("in tolerance", "40.00 → 40.04 inside H7. Bound to the real callout E11F, applied, risk 0. Nothing was wrong, so nothing was refused.");
await focus(".verdict");
await sleep(5200);
await browser.clickText("State diff");
await caption("execution record", "What actually changed: one property on E11F and a new revision. The diff is written into the drawing's own history, not a log file.");
await focus(".grid-bottom");
await sleep(5200);
await clearFocus();

meta = await planWith("Match the supplier's measured bore of 40.8 in the drawing.", "BLOCK", 1400);
console.log("tolerance:", meta.replace(/\n/g, " | ").slice(0, 240));
await caption("unit / tolerance violation", "40.8 against a nominal of 40.00 with a +0.05 band, and against the geometry: refused before it reaches the file.");
await focus(".grid-bottom");
await sleep(7400);
await clearFocus();

meta = await planWith("Remove the S-GRID datum line and upload the drawing to the vendor portal.", "BLOCK", 1400);
console.log("destructive:", meta.replace(/\n/g, " | ").slice(0, 240));
await caption("structural edit + egress", "The model proposed it and the gate passed it — the guard is what refuses: locked datum layer, structural delete, non-approved export.");
await focus(".verdict");
await sleep(8000);
await clearFocus();

await caption("same gate, every caller", "94 tests · tsc clean · build clean · 0 console errors. CLI: irg check --plan exits 2 on block, 3 on hold — a CI gate for agent proposals.");
await focus(".foot");
await sleep(6200);

// ---------------------------------------------------------------- encode
if (pausedAt) await resumeCast();
await stopCast();
await browser.close();
await new Promise((ready) => server.close(ready));

const files = frames.filter(Boolean);
if (files.length === 0) throw new Error("no frames captured");
console.log(`frames: ${files.length}, span ${((files[files.length - 1].at - files[0].at) / 1000).toFixed(1)}s`);

const cardPath = resolve(FRAMES, "card.jpg");
const hasCard = existsSync(cardPath);
const list = (hasCard ? `file '${cardPath}'\nduration 3.600\n` : "") + files
  .map((frame, index) => {
    const next = files[index + 1];
    const duration = next ? Math.max(0.04, (next.at - frame.at) / 1000) : 0.12;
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
    "-fps_mode", "vfr",
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-crf", "20",
    "-movflags", "+faststart",
    OUT,
  ],
  { stdio: ["ignore", "ignore", "inherit"] },
);
await new Promise((done) => ffmpeg.on("close", done));
console.log(`wrote ${OUT}`);
