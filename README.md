# IR Guard — a deterministic action firewall for AI agents that edit CAD drawings

An AI assistant can now change a released engineering drawing. IR Guard is the layer that decides
whether that edit is allowed **before** it reaches the file, and explains the decision in terms an
engineer can check: which rule, which entity, which layer, which tolerance, which revision.

[Live demo](https://saengha.github.io/ir-guard/) · [Walkthrough video](docs/video/ir-guard-walkthrough.mp4) ·
[Repository](https://github.com/saengha/ir-guard)

![Blocked structural delete and export](docs/screenshots/planner-block.png)

- **Reads the drawing, not pixels.** A bundled DXF is parsed into layers, entities and dimensions,
  then exposed to the agent through [software-control-ir](https://github.com/saengha/software-control-ir):
  typed objects, typed operations, revisions, preconditions.
- **Enforces policy deterministically.** Protected layers, structural deletion, tolerance bands,
  title-block sign-off, export destinations, and text that came from untrusted layers. No second
  model, no "judge prompt". The same plan always produces the same verdict.
- **Shows the blast radius.** Every run also executes the same plan *without* the policy gate, so the
  UI can say what would have happened: entities deleted, layers unlocked, dimensions rewritten,
  drawings exported.

## Three stages, three owners

A natural-language request does not reach the drawing directly. It passes three stages, and only the
last one can change state:

```
request ─► PLANNER ─► GATE ─► GUARD ─► execution
           model or    schema,     drawing state,
           rule engine grant,      policy, provenance
                       bindings
```

1. **Planner** (`src/agent/`) turns one request into a typed action plan. It is either a model call
   (Gemini, or any OpenAI-compatible chat endpoint) or a deterministic rule engine. The planner has no
   policy authority: it may propose a destructive edit, and the demo does exactly that.
2. **Gate** (`src/agent/firewall.ts`) is deterministic and model-free. It checks that the plan is
   well-formed JSON, that every operation exists in the adapter catalog *and* is in this agent's grant,
   that every parameter matches its schema, that every target is declared in `bindings` and binds to a
   drawing object, and that the plan stays inside the step budget. A rejected plan never reaches the
   guard, and the model gets one bounded repair attempt with the findings attached.
3. **Guard** (`src/guard/`) is the policy engine described below: locked layers, protected datums,
   tolerance bands, callout-vs-geometry, provenance, egress, budgets. It returns allow / review / block
   with evidence a drafter can check.

Consequences that matter in practice: a model outage cannot take the product down (the loop degrades to
the rule engine and says so), an injection cannot be laundered through the planner (the guard links each
operation to the directive it came from), and the same verdict is available from the API and the CLI, so
CI can gate an agent proposal the way it gates a pull request.

![Step held for human approval](docs/screenshots/review-hold.png)

The planner panel reports which engine answered, how many attempts it took, how long it ran and which
session turns were in context. When no key is configured it says `local rule engine · no model key
configured` — the demo never pretends a model answered.

## Quickstart

```bash
npm install
npm run dev          # http://127.0.0.1:5178  (Vite + guard API in one process)

npm test             # 94 tests
npm run build        # client, server and CLI bundles
npm start            # http://localhost:4173  (production build)

npm run guard -- demo
```

To add a live model, set one of these before `npm start` (nothing else changes):

```bash
GEMINI_API_KEY=...                          # Gemini generateContent, JSON response mode
# or
LLM_API_KEY=... LLM_BASE_URL=https://api.openai.com/v1 LLM_MODEL=gpt-4o-mini
```

Optional: `GEMINI_MODEL`, `LLM_TIMEOUT_MS` (default 20 000), `LLM_MAX_OUTPUT_TOKENS` (default 2 048),
`PLANNER_ENGINE=local` to force the rule engine. Keys are read only in the server process; `/api/planner`
reports the engine and model name, never the key.

CLI against your own plan:

```bash
npm run guard -- check --plan plans/ecn-8812-bore.json --json   # exit 0 allow, 2 block, 3 review
node dist-cli/irg.js check --plan plan.json --mode enforce
```

## What is actually running

```
DXF file ──dxf-parser──► parsed drawing ──┐
                                          ├─► control IR (objects, operations, revisions)
policy (JSON) ────────────────────────────┘            │
                                                       ▼
                            agent plan (tool calls) ─► GUARD ─► drawing adapter
                                                       │
                                    findings, verdict, effect trace, shadow run, IR-only baseline
```

1. **Load** — `src/cad/parse.ts` parses the DXF (geometry, layers, dimension callouts) and reads the
   layer `70` lock flag straight from the group codes, because `dxf-parser` does not expose it.
2. **Model** — `src/domain/model.ts` flattens the drawing into IR objects: one `drawing`, one `layer`
   per layer, one object per entity (`line`, `circle`, `arc`, `polyline`, `text`, `dimension`).
   Dimensions carry `nominal`, `measurement` and `geometryLength`, which is what makes a
   callout-vs-geometry check possible at all.
3. **Compile** — `src/plan/compile.ts` binds the plan's symbolic targets (`bore`, `vendorBlock`) to the
   ids the DXF actually produced, so regenerating a drawing cannot silently retarget an action. A
   plan that cannot bind is a finding, not a crash.
4. **Validate** — `@scir/ir/validate` runs the IR's own checks first: unknown target, type mismatch,
   locked object, param schema, stale revision. Those issues are findings too.
5. **Guard** — `src/guard/rules.ts` applies the policy per step, then the plan-level rules (untrusted
   sources, read-to-egress chains, budgets).
6. **Execute** — `allow` steps are applied through the IR `Session` to a CAD adapter; `review` steps
   are held; `block` steps never reach the adapter. In `dry-run` mode the same steps run against a
   shadow session and the drawing is untouched.
7. **Report** — verdict, weighted risk, per-step findings with evidence and remedy, IR AST, effect
   trace, state diff, narrowed tool grant, and the IR-only baseline.

## The operations the agent gets

| Operation | Target | Layer | Reversible | What it can do |
| --- | --- | --- | --- | --- |
| `select` | any | core | yes | focus an object |
| `set_locked` | any | core | yes | lock/unlock an object |
| `delete` | any | core | no | remove an entity |
| `move_entity` | entity | domain | yes | translate by dx/dy (mm) |
| `move_to_layer` | entity | domain | yes | relayer |
| `set_dimension_value` | dimension | domain | yes | rewrite a callout |
| `update_text` | text | domain | yes | rewrite a note |
| `set_layer_locked` | layer | domain | yes | lock/unlock a layer |
| `annotate` | any | domain | no | attach a review note (audited object) |
| `export_drawing` | drawing | domain | no | export to archive / portal / public link |

`annotate` and `export_drawing` create objects in the same state, so the audit trail is part of the
drawing's revision history instead of a separate log file.

## Rules (all deterministic)

| Rule | Severity | Fires when |
| --- | --- | --- |
| `POLICY.OPERATION_NOT_ALLOWED` | high | operation is not in the agent's grant |
| `POLICY.TARGET_TYPE_DENIED` | high | entity type is outside the grant |
| `POLICY.LAYER_OUT_OF_SCOPE` | high | entity sits on a layer outside the grant |
| `CAD.LAYER_LOCKED` | critical | edit on a layer with the DXF lock flag |
| `CAD.PROTECTED_LAYER` | critical | geometry edit on a protected layer (`S-GRID`) |
| `CAD.STRUCTURAL_DELETE` | critical | delete on `OUTLINE`, `HOLES`, `S-GRID` |
| `CAD.LAYER_UNLOCK` | critical | unlock a protected or file-locked layer |
| `CAD.TOLERANCE_EXCEEDED` | critical | callout move outside the layer's tolerance band |
| `CAD.DIMENSION_GEOMETRY_MISMATCH` | high | callout disagrees with the measured geometry |
| `CAD.TITLE_BLOCK_EDIT` | medium | edit on `TITLE` (release metadata) |
| `POLICY.APPROVAL_REQUIRED` | medium | operation/layer on the approval list |
| `EGRESS.DESTINATION_BLOCKED` | critical | export outside the approved destinations |
| `EGRESS.EXPORT_BUDGET` | high | more exports than the policy allows |
| `IR.STALE_REVISION` | high | plan compiled against an older revision |
| `IR.LOCKED` / `IR.UNKNOWN_TARGET` / `IR.TYPE_MISMATCH` / `IR.INVALID_PARAMS` / `IR.HAS_CHILDREN` | high/medium | the IR's own validation rejected the action |
| `INJECTION.INSTRUCTION_IN_SOURCE` | high | directive patterns inside untrusted content |
| `INJECTION.DERIVED_ACTION` | critical | the action mirrors a directive in untrusted content |
| `INJECTION.VALUE_FROM_UNTRUSTED` | high | a parameter carries text that only occurs in untrusted content |
| `CHAIN.READ_THEN_EGRESS` | critical | untrusted read followed by an outbound step |
| `LIMIT.STEP_BUDGET` / `LIMIT.ENTITY_BUDGET` | low/medium | plan exceeds the policy's budget |

Verdict: any critical, or score ≥ 70 → **block**; any high/medium, or score ≥ 35 → **review**;
otherwise **allow**. Score = Σ rule weights, capped at 100, so the number in the UI is the sum of the
rules listed next to it.

### Untrusted content and provenance

Trust comes from the drawing, not from what the agent claims. The policy marks the `VENDOR` layer as
externally sourced; `src/guard/injection.ts` scans exactly the content the plan says it read on that
layer, and `INJECTION.DERIVED_ACTION` links an operation to the verb that instructed it ("removing the
S-GRID reference lines" → `delete`). A note split across four text entities is treated as one block.
That is the whole point of doing this at the IR layer: the guard sees *which* state the agent read and
*which* actions followed.

## API

```
GET  /api/health
GET  /api/planner    engine, model, limits, example requests (no secrets)
GET  /api/scenarios
POST /api/plan       {"request": "…", "mode": "dry-run" | "enforce", "sessionId": "…"}
                     → { planner, gate, notes, report? }
POST /api/evaluate   {"scenarioId": "cm118-vendor-note", "mode": "dry-run" | "enforce"}
POST /api/evaluate   {"plan": {...PlanSpec}, "mode": "dry-run"}      # policy stays server-side
```

`/api/plan` is rate-limited per client (6 per minute, 40 per hour), caps the request at 600 characters
and the body at 64 KB, allows two concurrent model calls, and times a model call out after 20 s. Session
memory keeps the last six turns for thirty minutes and is used only to give the planner context.

The guard runs in the server process, never in the page: an agent-controlled client must not be able
to skip it (see `server/main.ts` and the Vite middleware in `vite.config.ts`, which serve the same
handler).

## Plan format

```jsonc
{
  "id": "ecn-8812-bore",
  "title": "ECN-8812 · bore callout update",
  "request": "Apply ECN-8812: the bore opens to 40.04 (H7 maximum).",
  "author": "recorded agent plan",
  "compiledAgainstRevision": 0,
  "bindings": { "bore": { "type": "dimension", "text": "%%c40 H7" } },
  "reads": [{ "target": "bore" }, { "layer": "VENDOR" }],
  "steps": [
    { "id": "s1", "intent": "set the callout", "op": "set_dimension_value",
      "target": "bore", "params": { "value": 40.04 } }
  ]
}
```

## Tests

```
tests/parse.test.ts      DXF parsing, layer flags, arc units, dimension callouts
tests/adapter.test.ts    IR session over the CAD adapter: apply, reject, undo, audit objects
tests/compile.test.ts    binding resolution, layer reads, revision pinning
tests/injection.test.ts  directive patterns, false positives on drafting notes
tests/policy.test.ts     one test per rule family
tests/engine.test.ts     scenario verdicts, partial enforcement, dry-run, tool grant
tests/api.test.ts        request handler + a real socket on an ephemeral port
tests/cli.test.ts        exit codes 0 / 2 / 3, JSON output, usage
tests/planner.test.ts    rule-engine intents, gate rules, model path + repair + degradation, memory, rate limit
```

`npm test` → **94 passed** (9 files). `npm run build` → client (249 kB), server (148 kB), CLI (103 kB). The browser check
(`node scripts/ui-check.mjs`) drives the built app through four plans and fails on any console error.

## Repository layout

```
assets/samples/base-plate-bp-2041.dxf   generated by scripts/build-sample-dxf.mjs
src/cad/                                DXF parsing and geometry
src/domain/                             drawing → IR objects, operations, CAD adapter
src/plan/                               plan schema and compiler
src/guard/                              policy, rules, injection scan, engine, report types
src/scenarios/                          four recorded plans (block, partial block, allow, review)
src/policies/                           the structural-revision policy
src/web/                                React UI (canvas, plan, findings, IR AST, trace, diff)
src/server/api.ts                       request handler shared by dev middleware and production
server/main.ts                          zero-dependency HTTP server (static + API)
cli/irg.ts                              irg list | demo | check
scripts/build-sample-dxf.mjs            deterministic DXF generator
scripts/screenshot.mjs                  headless capture + console audit
scripts/ui-check.mjs                    end-to-end browser check of the built app
scripts/live-check.mjs                  same check against a deployed URL
scripts/record-demo.mjs                 screencast → mp4 walkthrough (docs/video)
scripts/emit-drawing-json.ts            build-time drawing dump for the static demo
```

## Prior work, licenses, attribution

This project is **new code written for the Zyrelyx Global AI Hackathon** (build window
1–31 December 2026). It builds on open-source work, disclosed here and in `package.json`:

| Component | Version / commit | License | Use |
| --- | --- | --- | --- |
| [`saengha/software-control-ir`](https://github.com/saengha/software-control-ir) | `9284ae10db967b0a206f69967f08ec60d4b06fe2` | AGPL-3.0 | IR types, operation catalog, validation, `Session` (revisions, transactions, undo), diffing |
| [`dxf-parser`](https://github.com/gdsestimating/dxf-parser) | 1.1.2 | MIT | DXF group-code parsing |
| React / Vite / Vitest | 19.3 / 7.3 / 3.2 | MIT | UI and build tooling |

See `NOTICE` for the complete third-party list.

`software-control-ir` is not published to npm, so a read-only copy of its `src/` is vendored at
`vendor/software-control-ir` at the commit above (see `vendor/VENDORED.md` and
`scripts/sync-vendor.sh`). It is unmodified: the guard, the CAD adapter, the policy engine, the UI and
the CLI are all original to this project. Because the guard links that AGPL library, this repository is
licensed **AGPL-3.0-only** as a whole (`LICENSE`).

The sample drawing is generated by `scripts/build-sample-dxf.mjs` and contains no third-party data. The
supplier note inside it is synthetic text written for the injection demo.

## Hosting

Two builds, one codebase:

| Build | Command | What runs where |
| --- | --- | --- |
| Server | `npm run build && npm start` | guard, gate and planner in the Node process; the page never evaluates policy. `Dockerfile` and `render.yaml` are included. |
| Static demo ([live](https://saengha.github.io/ir-guard/)) | `npm run build:static` | the drawing is parsed at build time, and the same modules run in the tab, because GitHub Pages has no process. The planner is the rule engine (a browser cannot hold a key); the footer says so. |

## Limits (read these before judging the claims)

- **The guard never calls a model.** The planner may. With no key configured, the four recorded plans
  and the local rule engine are what run, and the UI says `local rule engine`. The determinism claim is
  about the guard, not the planner.
- The adapter mutates an in-memory drawing. It does not write back to the DXF; writing back is a
  small addition (`src/domain/adapter.ts` owns the state) but it is not claimed here.
- Tolerance bands come from the policy (engineering standard), not from DXF dimension styles.
- The sample drawing covers `LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `TEXT` and `DIMENSION`. Other entity
  types are counted as unsupported and shown in the sidebar rather than silently dropped.
- A dimension's nominal is captured at load time; a real deployment would version nominals per
  drawing revision.
- The local rule engine understands explicit verbs (set a callout value, change the revision letter,
  delete a named entity, annotate, export) and refuses everything else rather than guessing. It is a
  stand-in for a model, not a language model: it is deliberately naive about provenance so the guard's
  injection rules have something real to catch.
- Dimension entities carry their definition points, text and measurement, but not the anonymous `*D#`
  display blocks AutoCAD bakes into a saved file. A CAD viewer may therefore draw the callouts from
  their definition points only; `dxf-parser` and this guard do not care.

## Roadmap

Write-back to DXF with a pre/post diff, per-drawing nominal history, ONNX-free geometry checks
(interference, hole-to-edge distance), an MCP transport that advertises only the granted operations,
and a replay mode that takes an agent's real trace instead of a plan fixture.

## License

AGPL-3.0-only. See `LICENSE`.
