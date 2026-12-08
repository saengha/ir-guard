# GenHacks: what to submit, and why it must be a different build

Status: **plan only** — nothing in this file has been built. Written 2026-12-08.

## 1. The compliance question first

Two Devpost events are open at the same time:

| Event | Deadline | What it asks for |
| --- | --- | --- |
| **Zyrelyx Global AI Hackathon** | 2026-12-31, 20:45 IST | autonomous agents / agentic systems, $15,000, one entry per participant |
| **GenHacks** (track: AI, Agentic Systems, Cybersecurity, Dev Tools) | 2026-12-26 | new projects only, open-source libraries allowed **if listed in the description** |

Rules that decide this:

- Zyrelyx: all core code, prompts and assets must be built inside 1–31 Dec 2026; third-party
  components credited; **one submitted entry per participant**.
- GenHacks: projects started before **1 Nov 2026** are out; open-source libraries are allowed when the
  description lists them.
- Devpost's own rule across events: an entry must be your own original work for *that* event; submitting
  the same project to two hackathons is exactly the case that gets an entry disqualified or a prize
  revoked when a judge notices the other submission page.

`IR Guard` (this repository) was built 8–9 Dec 2026, so it sits inside both windows — but that does not
make it safe to submit twice. **Decision: IR Guard goes to Zyrelyx only.** GenHacks needs a second,
genuinely different project: new repository, new domain, new code, its own Devpost page. Reusing an
open-source library in both is fine; reusing the entry is not.

## 2. The GenHacks project: "MCP Surface Auditor"

> A security tool for the agent era: point it at an MCP server, and it tells you — deterministically —
> what that server can actually do to your machine, then generates the least-privilege policy and a
> regression test that fails when the surface grows.

Why this and not another guardrail demo:

- **Different problem.** IR Guard protects one document being edited; MCP Surface Auditor audits a
  *tool surface* before an agent is ever connected. One is runtime enforcement, the other is supply-chain
  review — no shared code, no shared UI, no shared policy format.
- **Crowded-but-open niche.** MCP security discussion is loud and tooling is thin: people hand-review
  JSON schemas. A scanner that fingerprints dangerous capabilities (shell exec, filesystem write,
  network egress, credential access, unbounded queries) and produces a machine-checkable policy is
  immediately useful to any dev team shipping an MCP server.
- **Dev-tool shape fits the track.** CLI-first, CI-friendly (`mcp-audit check`, exit codes), plus a
  small web report — the track explicitly names Dev Tools and Cybersecurity.

### Scope for the submission (decide by Dec 12)

1. **Collector** — connect to an MCP server over stdio (and streamable HTTP), call `tools/list`,
   `resources/list`, `prompts/list`; store the raw descriptors with the server's handshake metadata.
2. **Capability classifier** — deterministic rules over tool name, description and JSON Schema
   (path globs, `command`/`args` params, URL hosts, `--dangerously` style flags), producing capability
   tags: `exec`, `fs.read`, `fs.write`, `net.egress`, `secrets`, `db.write`, `billing`.
3. **Risk model** — per-tool and per-server score with the same "weighted rules, capped, explainable"
   discipline as IR Guard, but for a different object (a tool surface, not an action).
4. **Policy generator** — emits a least-privilege allowlist (tool names + argument constraints) in a
   small, documented JSON format, plus a human-readable diff of what was removed and why.
5. **Regression harness** — `mcp-audit check --baseline surface.json` fails CI when a server adds a
   dangerous capability or widens a schema; a test suite with fixture servers covers both directions.
6. **Web report** — one page: server, tools, capability matrix, diffs, generated policy. No fake stats.

Deliberately *not* in scope: hosting third-party servers, proxying live agent traffic, or anything that
needs an LLM call.

### Deliverables and acceptance

- [ ] New repository `mcp-surface-audit`, MIT or AGPL, no files copied from `genhacks-ir-guard`
- [ ] `npm i && npm run audit -- --server "node fixtures/evil-server.mjs"` works offline
- [ ] ≥ 3 fixture MCP servers: clean, over-broad, prompt-injection-flavoured descriptions
- [ ] ≥ 40 tests, CI green, `typecheck` clean
- [ ] README with the capability rule table and the honest limits
- [ ] Devpost description listing every dependency (MCP SDK, vitest, etc.) and the start date
- [ ] 2–4 minute walkthrough recorded on the built artifact

## 3. Timeline

| Dates | Work |
| --- | --- |
| Dec 9–11 | read GenHacks rules page end to end; confirm track + judging weights; reserve the idea |
| Dec 12–14 | MCP stdio client + descriptor collector + fixtures |
| Dec 15–19 | classifier, risk model, policy generator |
| Dec 20–22 | regression harness, CI, web report page |
| Dec 23–24 | tests, README, screenshots, `npm run build` on a clean clone |
| Dec 25 | record walkthrough; write Devpost description |
| Dec 26 | submit (leave ≥ 6 h buffer before the deadline) |

Zyrelyx work (deployment URL, video, submission text for IR Guard) must be finished **before** Dec 22 so
the two do not collide in the last week.

## 4. Rules to re-check before submitting GenHacks

1. Exact deadline and timezone on the GenHacks page (not this note).
2. Whether it requires a public repo, a hosted demo, or accepts a local-first tool.
3. Whether it has its own "no prior work" cut-off that differs from 1 Nov 2026.
4. Whether the track has a maximum team size (it is one person here).
5. Whether the same *library* credit is enough, or each project must list its own dependencies.

If any of those make a second entry risky — or if the Zyrelyx submission slips past Dec 22 — the
fallback is to skip GenHacks rather than risk the larger prize on a duplicate entry.
