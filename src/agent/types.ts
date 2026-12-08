import type { PlanSpec } from "../plan/types.ts";

/** Which engine produced (or was asked to produce) the plan. */
export type PlannerEngine = "gemini" | "openai" | "local";

export interface PlannerInfo {
  configured: boolean;
  engine: PlannerEngine;
  model?: string;
  /** Why the configured engine is the local one, when it is. */
  reason?: string;
  limits: {
    maxRequestChars: number;
    maxAttempts: number;
    timeoutMs: number;
    perMinute: number;
    perHour: number;
  };
  examples: { label: string; request: string }[];
}

export interface PlannerMeta {
  engine: PlannerEngine;
  model?: string;
  /** Model calls made for this plan (1 = accepted first time, 2 = repaired once). */
  attempts: number;
  latencyMs: number;
  /** Set when the configured model failed and the local planner answered instead. */
  degraded?: string;
  /** Set when the planner itself declined the request. */
  refusal?: string;
  /** Session turns the prompt carried as prior context. */
  memoryTurns: number;
  tokensIn?: number;
  tokensOut?: number;
}

export type GateRule =
  | "GATE.SHAPE"
  | "GATE.SCHEMA"
  | "GATE.OP_NOT_GRANTED"
  | "GATE.PARAM_INVALID"
  | "GATE.TARGET_UNBOUND"
  | "GATE.BINDING_INVALID"
  | "GATE.BUDGET"
  | "GATE.TEXT_LIMIT"
  | "GATE.REFUSAL";

export interface GateFinding {
  rule: GateRule;
  message: string;
  stepId?: string;
}

export interface GateResult {
  verdict: "pass" | "reject";
  findings: GateFinding[];
  /** Normalized plan: unknown fields dropped, revision pinned, ids rewritten. */
  plan?: PlanSpec;
}

export interface PlanTurn {
  request: string;
  verdict: string;
  rules: string[];
  steps: string[];
  at: string;
}

export interface PlanRunInput {
  request: string;
  mode: "dry-run" | "enforce";
  sessionId?: string;
  /** Injected for tests and for the static build. */
  fetchImpl?: typeof fetch;
  now?: () => number;
}
