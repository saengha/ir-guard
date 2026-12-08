import drawingJson from "../generated/drawing.json";
import { runPlanner } from "../agent/orchestrator.ts";
import type { PlannerMeta } from "../agent/types.ts";
import type { ParsedDrawing } from "../cad/types.ts";
import { describePolicy, evaluate, summarizeDrawing } from "../guard/engine.ts";
import type { GuardReport, Mode } from "../guard/report.ts";
import type { PlanSpec } from "../plan/types.ts";
import { getScenario, SCENARIOS, scenarioSummaries } from "../scenarios/plans.ts";

/**
 * The same evaluation loop as `src/server/api.ts`, minus the filesystem.
 *
 * The static demo (GitHub Pages) has no process to host the guard, so this
 * module runs it in the page. There is no agent on the other end of that page
 * — the visitor is the operator — which is why the trust boundary that matters
 * in the hosted build (a client must not be able to skip the guard) does not
 * exist here. The server build remains the deployment for an agent behind an
 * API; this one exists so a judge can open a URL and press the same buttons.
 */
const drawing = drawingJson as unknown as ParsedDrawing;
const policy = SCENARIOS[0].policy;

export function loadDrawing(): ParsedDrawing {
  return drawing;
}

export function catalog() {
  return {
    scenarios: scenarioSummaries(),
    drawing: summarizeDrawing(drawing, policy),
    policy: describePolicy(policy, []),
  };
}

export function evaluateById(scenarioId: string, mode: Mode): GuardReport {
  const scenario = getScenario(scenarioId);
  if (!scenario) throw new Error(`unknown scenario ${scenarioId}`);
  return evaluate({ drawing, policy: scenario.policy, plan: scenario.plan, mode });
}

export function evaluatePlan(plan: PlanSpec, mode: Mode): GuardReport {
  return evaluate({ drawing, policy, plan, mode });
}

export interface LocalPlanResult {
  ok: boolean;
  planner: PlannerMeta;
  gate: { verdict: "pass" | "reject"; findings: { rule: string; message: string; stepId?: string }[] };
  notes: string[];
  inputFlags: { label: string; excerpt: string }[];
  report?: GuardReport;
}

export async function planInPage(request: string, mode: Mode, sessionId: string): Promise<LocalPlanResult> {
  const outcome = await runPlanner({
    request,
    mode,
    drawing,
    policy,
    sessionId,
    config: { engine: "local", timeoutMs: 1000, maxOutputTokens: 256, reason: "static demo build" },
  });
  return {
    ok: outcome.ok,
    planner: { ...outcome.planner, engine: "local", model: undefined },
    gate: outcome.gate,
    notes: outcome.notes,
    inputFlags: outcome.inputFlags,
    ...(outcome.report ? { report: outcome.report } : {}),
  };
}

export const PLANNER_LIMITS = { maxRequestChars: 600, maxAttempts: 1, timeoutMs: 0, perMinute: 0, perHour: 0 };
