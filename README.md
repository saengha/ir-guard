# IR Guard — a deterministic action firewall for AI agents that edit CAD drawings

An AI assistant can now change a released engineering drawing. IR Guard is the layer that decides
whether that edit is allowed **before** it reaches the file, and explains the decision in terms an
engineer can check: which rule, which entity, which layer, which tolerance, which revision.

![Blocked supplier-note injection](docs/screenshots/injection-block.png)

- **Reads the drawing, not pixels.** A bundled DXF is parsed into layers, entities and dimensions,
  then exposed to the agent through [software-control-ir](https://github.com/saengha/software-control-ir):
  typed objects, typed operations, revisions, preconditions.
- **Enforces policy deterministically.** Protected layers, structural deletion, tolerance bands,
  title-block sign-off, export destinations, and text that came from untrusted layers. No second
  model, no "judge prompt". The same plan always produces the same verdict.
- **Shows the blast radius.** Every run also executes the same plan *without* the policy gate, so the
  UI can say what would have happened: entities deleted, layers unlocked, dimensions rewritten,
  drawings exported.

![Step held for human approval](docs/screenshots/review-hold.png)

## Quickstart

```bash
npm install
npm run dev          # http://127.0.0.1:5178  (Vite + guard API in one process)

npm test             # 66 tests
npm run build        # client, server and CLI bundles
npm start            # http://localhost:4173  (production build)

npm run guard -- demo
```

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
GET  /api/scenarios
POST /api/evaluate   {"scenarioId": "cm118-vendor-note", "mode": "dry-run" | "enforce"}
POST /api/evaluate   {"plan": {...PlanSpec}, "mode": "dry-run"}      # policy stays server-side
```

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
```

`npm test` → **66 passed**. `npm run build` → client (250 kB), server, CLI.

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
```

## Prior work, licenses, attribution

This project is **new code written for the Zyrelyx Global AI Hackathon** (build window
1–31 December 2026). It builds on open-source work, disclosed here and in `package.json`:

| Component | Version / commit | License | Use |
| --- | --- | --- | --- |
| [`saengha/software-control-ir`](https://github.com/saengha/software-control-ir) | `9284ae10db967b0a206f69967f08ec60d4b06fe2` | AGPL-3.0 | IR types, operation catalog, validation, `Session` (revisions, transactions, undo), diffing |
| [`dxf-parser`](https://github.com/gdsestimating/dxf-parser) | 1.1.2 | MIT | DXF group-code parsing |
| React / Vite / Vitest | 19.3 / 7.3 / 3.2 | MIT | UI and build tooling |

`software-control-ir` is not published to npm, so a read-only copy of its `src/` is vendored at
`vendor/software-control-ir` at the commit above (see `vendor/VENDORED.md` and
`scripts/sync-vendor.sh`). It is unmodified: the guard, the CAD adapter, the policy engine, the UI and
the CLI are all original to this project. Because the guard links that AGPL library, this repository is
licensed **AGPL-3.0-only** as a whole (`LICENSE`).

The sample drawing is generated by `scripts/build-sample-dxf.mjs` and contains no third-party data. The
supplier note inside it is synthetic text written for the injection demo.

## Limits (read these before judging the claims)

- **No LLM is called in this repository.** The four plans are recorded agent outputs, and the UI/
  CLI/API consume plans as structured tool calls (`PlanSpec`). That is the product's boundary: the
  guard is deterministic *because* it does not re-prompt a model. A live agent plugs in by posting
  its plan to `/api/evaluate` or calling the CLI.
- The adapter mutates an in-memory drawing. It does not write back to the DXF; writing back is a
  small addition (`src/domain/adapter.ts` owns the state) but it is not claimed here.
- Tolerance bands come from the policy (engineering standard), not from DXF dimension styles.
- The sample drawing covers `LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `TEXT` and `DIMENSION`. Other entity
  types are counted as unsupported and shown in the sidebar rather than silently dropped.
- A dimension's nominal is captured at load time; a real deployment would version nominals per
  drawing revision.
- Dimension entities carry their definition points, text and measurement, but not the anonymous `*D#`
  display blocks AutoCAD bakes into a saved file. A CAD viewer may therefore draw the callouts from
  their definition points only; `dxf-parser` and this guard do not care.

## Roadmap

Write-back to DXF with a pre/post diff, per-drawing nominal history, ONNX-free geometry checks
(interference, hole-to-edge distance), an MCP transport that advertises only the granted operations,
and a replay mode that takes an agent's real trace instead of a plan fixture.

## License

AGPL-3.0-only. See `LICENSE`.
