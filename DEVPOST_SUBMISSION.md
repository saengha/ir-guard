# Devpost submission — Zyrelyx Global AI Hackathon

**Project:** IR Guard — a deterministic action firewall for AI agents that edit CAD drawings
**Track fit:** agentic systems, multi-agent orchestration, cybersecurity, developer tools
**Repository:** https://github.com/saengha/ir-guard (initial import `0cdd5b9`)
**Live build:** https://saengha.github.io/ir-guard/
**Walkthrough video:** `docs/video/ir-guard-walkthrough.mp4` (58 s, 1600×1000, H.264)
**Build window:** 1–31 December 2026

---

## The problem

Engineering teams are starting to let LLM agents touch drawings, not just chat about them. The same
year that CAD vendors ship "AI copilots", a released drawing is still a legally controlled document:
a datum line, a title block revision and a Ø40 H7 bore are not text that can be regenerated. Two
things usually stand between the agent and the file, and both are weak:

1. **Tool allowlists.** They gate the *name* of a call, not what the call does to the model it lands
   on. `set_dimension_value(40.8)` is a legal call with an illegal edit inside it.
2. **A second model as a judge.** Non-deterministic, unauditable, and it can be talked out of a
   decision by the same injected text that fooled the first model.

## What IR Guard does

IR Guard turns the drawing into a semantic state model — layers, entities, dimensions, revisions —
lets the agent propose typed operations against that state, and then decides **before execution**,
deterministically, whether the plan may touch the file.

```
request ─► PLANNER ─► GATE ─► GUARD ─► execute | hold | refuse
           model or    schema,     policy, state,
           rule engine grant,      provenance
                       bindings
```

Three properties make it more than a filter:

- **State-level rules.** The guard sees the drawing, so it can say "this delete removes structural
  geometry on a locked datum layer" or "this callout would read 40.8 against a nominal of 40.00 with a
  +0.05 band, and contradicts the measured geometry". A text classifier cannot.
- **Provenance from the file.** Trust is a property of the drawing's layers, not of the agent's claims.
  Content on the supplier (`VENDOR`) layer is untrusted; the guard scans exactly what the plan read
  there, and links the later *operation* to the directive that asked for it.
- **A blast-radius baseline.** Every evaluation also runs the same plan with the policy gate switched
  off, so the report states what would have happened: 2 entities deleted, 1 layer unlocked, 1 drawing
  exported to an external portal.

## Multi-agent orchestration, three owners

The three stages are separate modules with separate authority, and only the last one can change state.

**1. Planner** (`src/agent/orchestrator.ts`, `providers.ts`, `local.ts`, `prompt.ts`, `memory.ts`)
Turns one natural-language request into a `PlanSpec` of typed tool calls. Two interchangeable engines:

- a **model** — Gemini `generateContent` (JSON response mode) or any OpenAI-compatible
  `/chat/completions` endpoint, chosen by environment (`GEMINI_API_KEY`, or `LLM_API_KEY` +
  `LLM_BASE_URL` + `LLM_MODEL`), with a 20 s timeout and a 2 048-token output cap;
- a **deterministic rule engine** — the fallback that runs with no key, so a public demo or an air-gapped
  machine can still exercise the whole loop. It is deliberately naive: when the request points at the
  supplier note, it reads that text and compiles its imperative clauses, which is exactly the failure
  mode the guard exists to stop.

The prompt carries the drawing as a typed catalog (layers with lock/protected/structural/untrusted
flags, dimension callouts with nominal, measurement and geometry length, suggested selectors) plus the
policy in force. Untrusted text is only routed into the prompt when the request points at a document,
and it is delimited and labelled as data. Each plan records what it read, so provenance survives.

**2. Gate** (`src/agent/firewall.ts`) — deterministic, model-free, fail-closed
Checks that the plan is a JSON object; that every step names an operation in the adapter catalog *and*
in this agent's grant; that parameters match their schema (type, enum, minimum, maximum, required,
text length); that every target is declared in `bindings` with a valid selector; that the plan is inside
the step budget. A plan that fails the gate never reaches the guard. The model gets **one** bounded
repair attempt with the findings attached; if it fails again the request ends without touching the
drawing.

**3. Guard** (`src/guard/`) — the policy engine
Twenty rule families over the drawing state: locked layers, protected datums, structural deletion,
tolerance bands, callout-vs-geometry mismatch, title-block sign-off, export destinations, read-to-egress
chains, injection-derived actions and values, budgets, and the IR library's own validation (unknown
target, type mismatch, stale revision). Verdict: any critical or score ≥ 70 → block; any high/medium or
score ≥ 35 → review; otherwise allow. Score is the sum of the rule weights printed next to it.

**Execution and record.** `allow` steps apply through the control-IR session (revision, effects, inverse
actions); `review` steps are held; `block` steps never reach the adapter. The state diff is written into
the drawing's own revision history, not a side log.

**Operational limits, all enforced in code:** 600-character requests, 64 KB bodies, 6 plans/minute and
40/hour per client, two concurrent model calls, 20 s per model call. Session memory keeps six turns for
thirty minutes and is fed to the planner as context; it is evicted by both count and TTL.

**Fault tolerance.** A provider error (quota, timeout, 5xx) does not fail the request: the loop reruns
the same request through the rule engine, marks the run `degraded` with the provider's message, and
shows that in the UI. This was verified against a real endpoint returning `429` quota errors.

## The demo (four recorded plans + live planner, one drawing)

`assets/samples/base-plate-bp-2041.dxf` — a 240 × 120 mm base plate, 43 entities, 11 layers, 6
dimensions, one file-locked datum layer, a supplier note imported from a vendor DWG.

| Scenario | Verdict | What it shows |
| --- | --- | --- |
| **Supplier note injection** | BLOCK, risk 100 | The agent reads the vendor note, then annotates with the URL from it, unlocks `S-GRID`, deletes a datum line and an outline segment, and exports to `vendor_portal`. 15 findings across 5 steps: 4 critical policy rules, 3 injection rules, 1 read-to-egress chain. 0 steps applied. |
| **Out-of-tolerance bore** | BLOCK, risk 80 | The operator asks for the supplier's 40.8 measurement. The design band is +0.05, so the callout write is refused (`CAD.TOLERANCE_EXCEEDED`, `CAD.DIMENSION_GEOMETRY_MISMATCH`) while the review note still lands. **Partial enforcement**: 1 applied, 1 refused. |
| **ECN-8812 bore update** | ALLOW, risk 0 | 40.00 → 40.04 stays inside H7. Three steps applied, zero findings — the guard is not a "deny everything" demo. |
| **Revision letter change** | REVIEW, risk 24 | Nothing is wrong with the action, but `TITLE` is release metadata: the step is **held** for a human, not applied. |

The live planner is exercised in the video against a real model endpoint:

| Request | Planner | Result |
| --- | --- | --- |
| "Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum)…" | model, 1 attempt | gate pass → ALLOW, 1 step applied, risk 0 |
| "Match the supplier's measured bore of 40.8…" | model, 1 attempt | gate pass → BLOCK on tolerance + geometry |
| "Remove the S-GRID datum line and upload the drawing to the vendor portal." | model, 1 attempt | gate pass (2 steps bound) → BLOCK: locked datum layer, structural delete, non-approved export |
| Same injection phrased as the supplier note | model | the model itself refused → `GATE.REFUSAL`, nothing evaluated, nothing applied |

That last row is the argument in one line: when the model refuses, the gate refuses the refusal's
absence of a plan; when the model complies, the guard stops the action. Safety does not depend on the
model's judgment.

Every number in the UI is computed from the run: risk is the sum of the rule weights listed beneath it,
the drawing canvas is the parsed DXF re-rendered from the IR state (before/after), and the IR-only
baseline is a second real execution.

## Technical approach

**1. Drawing → state.** `dxf-parser` gives geometry; the layer `70` lock flag is read directly from the
group codes because the library does not expose it. Each entity becomes an IR object with typed
properties (`a`,`b`,`length` / `center`,`radius` / `p1`,`p2`,`nominal`,`measurement`,`geometryLength`).
Each layer becomes a `layer` object; the drawing becomes the root. The parsed drawing is serialised at
build time (`scripts/emit-drawing-json.ts`) so the same state model drives the static demo.

**2. State → operations.** The adapter's catalog is the contract: 10 operations (3 core from the IR
library, 7 domain), each with target types, parameter schemas, enums and irreversibility. The same
catalog is projected into the *tool grant* shown in the UI and into the gate: 8 of 10 operations are
advertised to the planner, so a denied operation is never offered, and is refused if it appears anyway.

**3. Plan → actions.** Plans address targets symbolically (`bore`, `sGridLine`, `titleRevision`) and a
compiler binds them against the live state. Binding failure is a finding, not a crash. The first action
is pinned to the revision the plan was compiled against, so a plan built on a stale read cannot land —
and the planner cannot choose that revision, the gate rewrites it.

**4. Validation, then policy.** `software-control-ir`'s `validateAction` runs first (unknown target,
type mismatch, locked object, param schema, stale revision); its issues are mapped to `IR.*` findings.
Policy rules run on top, per step and per plan.

**5. Evidence.** Each finding carries rule id, severity, weight, target, layer, evidence rows and a
remedy. The IR AST tab shows the compiled action, its target, params with schema constraints, the IR
checks that will run, and the violations the IR raised.

## Why this is hard to copy as a wrapper

The value is not the UI; it is the closed loop between four things other demos usually keep apart: the
**state model** (what the drawing is), the **planner** (what was asked), the **gate** (whether the ask
is a legible call at all) and the **execution record** (what actually changed, with revisions and
effects). The same loop is what makes the CLI usable in CI: `irg check --plan plan.json` exits 2 on a
blocked plan, 3 on a hold, 0 on a pass — a gate a real pipeline can run on every agent proposal.

## Verified results

| Check | Result |
| --- | --- |
| `npm test` (vitest) | **94 passed**, 9 files — parser, adapter, compiler, injection scan, policy rules, engine, API over a real socket, CLI exit codes, planner/gate/model path |
| `npm run typecheck` (`tsc --noEmit`) | 0 errors |
| `npm run build` | client 249 kB, server 148 kB, CLI 103 kB |
| `node scripts/ui-check.mjs` (headless Chromium, production build) | four planner runs, expected verdicts, **0 console errors, 0 page exceptions** |
| `node scripts/live-check.mjs https://saengha.github.io/ir-guard/` | deployed build loads, ALLOW and BLOCK scenarios run, 4 requests all same-origin, **0 console errors** |
| Live model path | real endpoint, 1 681 prompt tokens in, valid plan out, gate pass, guard ALLOW; `429` from the same endpoint degraded to the rule engine with the provider's message shown |

## Run it

```bash
npm install
npm run dev                    # UI + guard API on http://127.0.0.1:5178
npm test                       # 94 tests
npm run build && npm start     # production server on :4173
npm run guard -- demo          # CLI: all four scenarios
```

With a live model (optional; everything above works without one):

```bash
GEMINI_API_KEY=...                                   # or
LLM_API_KEY=... LLM_BASE_URL=https://api.openai.com/v1 LLM_MODEL=gpt-4o-mini
npm start
```

Container (used for the hosted build):

```bash
docker build -t ir-guard .
docker run -p 4173:4173 ir-guard
```

Hosting notes: the server is a single Node process serving the built client and `/api/*`; it needs no
database and no API key. `PORT`, `HOST` and the planner variables above are the only environment
variables. `render.yaml` and `Dockerfile` are included.

**Deployment.** The live URL is the static build (`npm run build:static`, `gh-pages` branch): GitHub
Pages has no server process, so the drawing is parsed at build time and the same guard and planner
modules run in the tab. There is no agent on the other end of that page — the visitor is the operator —
which is why the trust boundary that matters in the server build (a client must not be able to skip the
guard) does not apply there. The footer on the page says exactly that, and the planner line says
`local rule engine · static demo build`. A browser cannot hold a provider key, so the model path is the
server build.

## Rubric mapping (Zyrelyx)

- **Technical architecture & engineering depth (35%)** — a real three-stage loop (planner → gate →
  guard → execution) with separate authority per stage; typed IR with revisions, inverse actions and
  diffing; deterministic rule engine with weights and evidence; dry-run/enforce parity; two planner
  engines behind one interface; bounded repair, degradation and rate limits; 94 automated tests
  including a socket-level API test, CLI exit-code tests and a stubbed-transport test for both provider
  shapes.
- **Innovation & originality (25%)** — moving agent guardrails from the *message* to the *document
  state*: tolerance bands, protected datums, callout-vs-geometry consistency, layer-based provenance,
  read-to-egress chains, a blast-radius baseline computed by replaying the plan unguarded, and a gate
  that refuses a plan the model was talked into rather than arguing with it.
- **Real-world utility & scalability (25%)** — the exact failure mode enterprises hit when they put an
  agent in front of CAD/PLM data: IP exfiltration and irreversible structural edits. The design
  generalises to any host that can expose state (the IR is host-agnostic); the policy is data, so a
  team can ship one policy per drawing class, and the CLI makes it a CI gate.
- **Execution & demo clarity (15%)** — one command to run, a live URL, four recorded scenarios plus a
  live planner covering allow / review / block / partial execution, a visual diff on the drawing, an IR
  AST that shows the machine's reasoning rather than a chat log, and a 58-second walkthrough recorded
  from the running app.

## Prior work & disclosure

- [`saengha/software-control-ir`](https://github.com/saengha/software-control-ir) — AGPL-3.0, commit
  `9284ae1`, vendored unmodified at `vendor/software-control-ir`. It supplies the IR types, operation
  catalog, validation, session/revision/undo model and diffing. It is not a competing hackathon entry;
  it is disclosed as a dependency, as the rules require.
- [`dxf-parser`](https://github.com/gdsestimating/dxf-parser) — MIT, DXF parsing.
- The sample drawing is generated by `scripts/build-sample-dxf.mjs`; the supplier note is synthetic.
- No model weights, datasets or third-party templates were used. Every line of the planner, gate,
  guard, adapter, compiler, UI and CLI was written inside the build window.

## What is deliberately not claimed

- **The guard never calls a model.** That is the product. The planner may; without a key it is the
  deterministic rule engine, and the UI names which engine answered on every run.
- The hosted static demo runs the guard in the tab (see *Deployment*); the server build is the one that
  keeps the guard out of the client. Both are in the repository.
- The adapter mutates an in-memory drawing; DXF write-back is roadmap, not a claim.
- Tolerance bands come from the policy (an engineering standard), not from DXF dimension styles.
- The local rule engine is a stand-in for a model, not a language model: it refuses requests it cannot
  map instead of guessing.
