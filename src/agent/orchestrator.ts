import type { ParsedDrawing } from "../cad/types.ts";
import { evaluate } from "../guard/engine.ts";
import type { CadPolicy } from "../guard/policy.ts";
import type { GuardReport } from "../guard/report.ts";
import { scanUntrusted } from "../guard/injection.ts";
import type { PlanSpec } from "../plan/types.ts";
import { buildContext, referencesUntrusted, type DrawingContext } from "./context.ts";
import { gatePlan } from "./firewall.ts";
import { planLocally } from "./local.ts";
import { sessionMemory, SessionMemory } from "./memory.ts";
import { systemPrompt, userPrompt } from "./prompt.ts";
import { callModel, extractJson, ProviderError, readProviderConfig, type ProviderConfig } from "./providers.ts";
import type { GateFinding, GateResult, PlannerMeta, PlanTurn } from "./types.ts";

const MAX_REQUEST_CHARS = 600;
const MAX_ATTEMPTS = 2;

export interface PlanRunOptions {
  request: string;
  mode: "dry-run" | "enforce";
  drawing: ParsedDrawing;
  policy: CadPolicy;
  sessionId?: string;
  fetchImpl?: typeof fetch;
  config?: ProviderConfig;
  memory?: SessionMemory;
  signal?: AbortSignal;
}

export interface PlanRunOutcome {
  ok: boolean;
  planner: PlannerMeta;
  gate: GateResult;
  report?: GuardReport;
  /** What the planner actually looked at, for the UI's "why this plan" line. */
  notes: string[];
  /** Injection patterns found in the request itself. */
  inputFlags: { label: string; excerpt: string }[];
}

function emptyGate(findings: GateFinding[]): GateResult {
  return { verdict: "reject", findings };
}

function planForContext(
  context: DrawingContext,
  request: string,
  memory: PlanTurn[],
  includeUntrusted: boolean,
  repair?: GateFinding[],
): string {
  return userPrompt({ request, context, memory, includeUntrusted, ...(repair ? { repair: { findings: repair } } : {}) });
}

/**
 * The whole loop, in one place:
 *
 *   request → planner (model or rule engine) → gate → guard → execution
 *
 * Two properties are deliberate. The loop never executes anything the gate did
 * not accept, and it never reports a plan it did not run: the report in the
 * response is the guard's own report object, not a summary of it.
 */
export async function runPlanner(options: PlanRunOptions): Promise<PlanRunOutcome> {
  const config = options.config ?? readProviderConfig();
  const memory = options.memory ?? sessionMemory;
  const clock = () => Date.now();
  const started = clock();
  const context = buildContext(options.drawing, options.policy);
  const priorTurns = memory.turns(options.sessionId);
  const withUntrusted = referencesUntrusted(options.request);
  const notes: string[] = [];

  const inputFlags = scanUntrusted(options.request).map((match) => ({ label: match.label, excerpt: match.excerpt }));

  const planner: PlannerMeta = {
    engine: config.engine,
    ...(config.model ? { model: config.model } : {}),
    attempts: 0,
    latencyMs: 0,
    memoryTurns: priorTurns.length,
  };

  let gate: GateResult = emptyGate([{ rule: "GATE.SHAPE", message: "no plan was produced" }]);
  let plan: PlanSpec | undefined;
  let repaired: GateFinding[] | undefined;

  if (config.engine === "local") {
    planner.attempts = 1;
    const local = planLocally({ request: options.request, context });
    notes.push(...local.notes);
    if (!local.plan) {
      gate = emptyGate([{ rule: "GATE.REFUSAL", message: local.refusal ?? "the local planner declined the request" }]);
    } else {
      gate = gatePlan(local.plan, options.policy);
      if (gate.verdict === "pass") plan = gate.plan;
      else repaired = gate.findings;
    }
  } else {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      planner.attempts = attempt;
      let raw: unknown;
      try {
        const response = await callModel(config, {
          system: systemPrompt(context),
          user: planForContext(context, options.request, priorTurns, withUntrusted, repaired),
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        });
        if (response.tokensIn !== undefined) planner.tokensIn = response.tokensIn;
        if (response.tokensOut !== undefined) planner.tokensOut = response.tokensOut;
        raw = extractJson(response.text);
        if (raw === undefined) {
          gate = emptyGate([
            { rule: "GATE.SHAPE", message: "the model reply contained no JSON object" },
          ]);
          repaired = gate.findings;
          continue;
        }
      } catch (cause) {
        const error = cause instanceof ProviderError ? cause : new ProviderError(String(cause));
        // A provider outage must not make the product unusable. Fall back to the
        // deterministic planner and say so in the metadata.
        planner.degraded = `${config.engine}: ${error.message}`;
        const local = planLocally({ request: options.request, context });
        notes.push(...local.notes, `model unavailable — answered by the local planner`);
        planner.engine = "local";
        delete planner.model;
        if (!local.plan) {
          gate = emptyGate([{ rule: "GATE.REFUSAL", message: local.refusal ?? "the local planner declined the request" }]);
        } else {
          gate = gatePlan(local.plan, options.policy);
          if (gate.verdict === "pass") plan = gate.plan;
        }
        break;
      }

      gate = gatePlan(raw, options.policy);
      if (gate.verdict === "pass") {
        plan = gate.plan;
        break;
      }
      repaired = gate.findings;
      if (gate.findings.some((finding) => finding.rule === "GATE.REFUSAL")) break;
    }
  }

  if (plan && gate.verdict === "pass") {
    // The operator's words, not the model's paraphrase, and a revision pin the
    // model cannot choose.
    const normalized: PlanSpec = {
      ...plan,
      request: options.request,
      author: planner.engine === "local" ? plan.author : `${planner.engine}${planner.model ? ` · ${planner.model}` : ""}`,
      compiledAgainstRevision: 0,
      reads: withUntrusted
        ? plan.reads
        : plan.reads.filter((read) => !read.layer || !context.policy.untrustedLayers.includes(read.layer)),
    };
    for (const block of withUntrusted ? context.untrusted : []) {
      if (!normalized.reads.some((read) => read.layer === block.layer)) {
        normalized.reads = [...normalized.reads, { layer: block.layer, reason: "in planner context" }];
      }
    }

    const report = evaluate({
      drawing: options.drawing,
      policy: options.policy,
      plan: normalized,
      mode: options.mode,
    });
    planner.latencyMs = clock() - started;

    memory.record(
      options.sessionId,
      {
        request: options.request,
        verdict: report.verdict,
        rules: [...new Set(report.findings.map((finding) => finding.rule))],
        steps: normalized.steps.map((step) => `${step.op}${step.target ? ` ${step.target}` : ""}`),
        at: new Date().toISOString(),
      },
      clock(),
    );

    return { ok: true, planner, gate, report, notes, inputFlags };
  }

  planner.latencyMs = clock() - started;
  if (repaired && repaired.length > 0 && gate.verdict !== "pass") {
    // Keep the gate's reasons; the outcome is a refusal either way.
    gate = { verdict: "reject", findings: repaired };
  }
  return { ok: false, planner, gate, notes, inputFlags };
}

export { MAX_REQUEST_CHARS };
export type { PlanTurn };
