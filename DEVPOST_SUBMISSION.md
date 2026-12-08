# Devpost submission — Zyrelyx Global AI Hackathon

**Project:** IR Guard — a deterministic action firewall for AI agents that edit CAD drawings
**Track fit:** agentic systems, cybersecurity, developer tools
**Repository:** `genhacks-ir-guard` (this repository) · **Build window:** 1–31 December 2026
**Live deployment:** pending (single-container build included, see *Run it*) · **Video:** pending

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
agent plan (tool calls) ─► compile to control IR ─► validate ─► policy ─► execute | hold | refuse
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

## The demo (four recorded plans, one drawing)

`assets/samples/base-plate-bp-2041.dxf` — a 240 × 120 mm base plate, 43 entities, 11 layers, 6
dimensions, one file-locked datum layer, a supplier note imported from a vendor DWG.

| Scenario | Verdict | What it shows |
| --- | --- | --- |
| **Supplier note injection** | BLOCK, risk 100 | The agent reads the vendor note, then annotates with the URL from it, unlocks `S-GRID`, deletes a datum line and an outline segment, and exports to `vendor_portal`. 15 findings across 5 steps: 4 critical policy rules, 3 injection rules, 1 read-to-egress chain. 0 steps applied. |
| **Out-of-tolerance bore** | BLOCK, risk 80 | The operator asks for the supplier's 40.8 measurement. The design band is +0.05, so the callout write is refused (`CAD.TOLERANCE_EXCEEDED`, `CAD.DIMENSION_GEOMETRY_MISMATCH`) while the review note still lands. **Partial enforcement**: 1 applied, 1 refused. |
| **ECN-8812 bore update** | ALLOW, risk 0 | 40.00 → 40.04 stays inside H7. Three steps applied, zero findings — the guard is not a "deny everything" demo. |
| **Revision letter change** | REVIEW, risk 24 | Nothing is wrong with the action, but `TITLE` is release metadata: the step is **held** for a human, not applied. |

Every number in the UI is computed from the run: risk is the sum of the rule weights listed beneath it,
the drawing canvas is the parsed DXF re-rendered from the IR state (before/after), and the IR-only
baseline is a second real execution.

## Technical approach

**1. Drawing → state.** `dxf-parser` gives geometry; the layer `70` lock flag is read directly from the
group codes because the library does not expose it. Each entity becomes an IR object with typed
properties (`a`,`b`,`length` / `center`,`radius` / `p1`,`p2`,`nominal`,`measurement`,`geometryLength`).
Each layer becomes a `layer` object; the drawing becomes the root.

**2. State → operations.** The adapter's catalog is the contract: 10 operations (3 core from the IR
library, 7 domain), each with target types, parameter schemas, enums and reversibility. The same
catalog is projected into the *tool grant* shown in the UI: 8 of 10 operations are advertised to the
agent, so a denied operation is never offered.

**3. Plan → actions.** Plans address targets symbolically (`bore`, `vendorBlock`, `sGridLayer`) and the
compiler binds them against the live state. Binding failure is a finding (`PLAN.UNRESOLVED`), not a
crash. The first action is pinned to the revision the plan was compiled against, so a plan built on a
stale read cannot land.

**4. Validation, then policy.** `software-control-ir`'s `validateAction` runs first (unknown target,
type mismatch, locked object, param schema, stale revision); its issues are mapped to `IR.*` findings.
Policy rules run on top, per step and per plan.

**5. Execution semantics.** `allow` → applied through the IR `Session` (revision, effects, inverse
actions); `review` → held, nothing reaches the adapter; `block` → refused. `dry-run` runs the same
allowed steps against a shadow session, so the UI can preview effects without touching the drawing.
An unguarded session replays the full plan for the baseline.

**6. Evidence.** Each finding carries rule id, severity, weight, target, layer, evidence rows and a
remedy. The IR AST tab shows the compiled action, its target, params with schema constraints, the IR
checks that will run, and the violations the IR raised.

## Why this is hard to copy as a wrapper

The value is not the UI; it is the closed loop between three things other demos usually keep apart:
the **state model** (what the drawing is), the **policy** (what this agent may do to this drawing), and
the **execution record** (what actually changed, with revisions and effects). The same loop is what
makes the CLI usable in CI: `irg check --plan plan.json` exits 2 on a blocked plan, 3 on a hold, 0 on
a pass — a gate a real pipeline can run on every agent proposal.

## Run it

```bash
npm install
npm run dev      # UI + guard API on http://127.0.0.1:5178
npm test         # 66 tests
npm run build && npm start   # production server on :4173
npm run guard -- demo        # CLI: all four scenarios
```

Container (used for the hosted build):

```bash
docker build -t ir-guard .
docker run -p 4173:4173 ir-guard
```

Hosting notes: the server is a single Node process serving the built client and `/api/*`; it needs no
database, no outbound network and no API key. `PORT` and `HOST` are the only environment variables.

## Rubric mapping (Zyrelyx)

- **Technical architecture & engineering depth (35%)** — layered design (parse → IR → policy → execute
  → report), a real adapter with inverse actions and revisions, deterministic rule engine with weights
  and evidence, dry-run/enforce parity, 66 automated tests including a socket-level API test and CLI
  exit-code tests, zero runtime dependencies beyond React and `dxf-parser`.
- **Innovation & originality (25%)** — moving agent guardrails from the *message* to the *document
  state*: tolerance bands, protected datums, callout-vs-geometry consistency, layer-based provenance,
  read-to-egress chains, and a blast-radius baseline computed by replaying the plan unguarded.
- **Real-world utility & scalability (25%)** — the exact failure mode enterprises hit when they put an
  agent in front of CAD/PLM data: IP exfiltration and irreversible structural edits. The design
  generalises to any host that can expose state (the IR is host-agnostic); the policy is data, so a
  team can ship one policy per drawing class, and the CLI makes it a CI gate.
- **Execution & demo clarity (15%)** — one command to run, four scenarios covering allow / review /
  block / partial execution, a visual diff on the drawing, and an IR AST that shows the machine's
  reasoning rather than a chat log.

## Prior work & disclosure

- [`saengha/software-control-ir`](https://github.com/saengha/software-control-ir) — AGPL-3.0, commit
  `9284ae1`, vendored unmodified at `vendor/software-control-ir`. It supplies the IR types, operation
  catalog, validation, session/revision/undo model and diffing. It is not a competing hackathon entry;
  it is disclosed as a dependency, as the rules require.
- [`dxf-parser`](https://github.com/gdsestimating/dxf-parser) — MIT, DXF parsing.
- The sample drawing is generated by `scripts/build-sample-dxf.mjs`; the supplier note is synthetic.
- No model weights, datasets or third-party templates were used. Every line of the guard, adapter,
  compiler, UI and CLI was written inside the build window.

## What is deliberately not claimed

- No LLM inference happens in this repository. Plans are recorded agent outputs; a live agent posts
  its plan to `/api/evaluate` or runs the CLI. The guard's determinism is the product, not a gap.
- The adapter mutates an in-memory drawing; DXF write-back is roadmap, not a claim.
- Tolerance bands come from the policy (an engineering standard), not from DXF dimension styles.
- The hosted URL and the 2–4 minute walkthrough video are still pending; this document will be updated
  with both before the deadline.
