import type { Json, ScirObject, Action } from "@scir/ir/types";

/** A selector resolved against the drawing state at compile time. */
export type TargetSelector =
  | { id: string }
  | {
      type?: string;
      layer?: string;
      /** `properties.name` — how a layer object is addressed. */
      name?: string;
      /** Exact `text` property (dimension callout or text content). */
      text?: string;
      textContains?: string;
      dimensionType?: number;
      /** Pick the nth match in drawing order when a selector is intentionally broad. */
      index?: number;
    };

export interface PlanStepSpec {
  id: string;
  /** What the agent says it is doing, in its own words. */
  intent: string;
  op: string;
  target?: string;
  params?: Record<string, Json>;
}

export interface PlanReadSpec {
  /** Single object the agent read. */
  target?: string;
  /** …or every entity on a layer, which is how a state query scoped to a layer returns. */
  layer?: string;
  reason?: string;
}

export interface PlanSpec {
  id: string;
  title: string;
  /** The operator's original request, as typed. */
  request: string;
  /** Model or agent that produced the plan. */
  author: string;
  /** Revision the plan claims it was compiled against. */
  compiledAgainstRevision?: number;
  bindings: Record<string, TargetSelector>;
  reads: PlanReadSpec[];
  steps: PlanStepSpec[];
}

export interface ResolvedTarget {
  alias: string;
  object: ScirObject;
}

export interface CompiledAction {
  stepId: string;
  spec: PlanStepSpec;
  action: Action;
  target?: ScirObject;
  targetAlias?: string;
}

export interface ResolvedRead {
  target: ScirObject;
  alias?: string;
  reason?: string;
}

export interface CompiledPlan {
  actions: CompiledAction[];
  reads: ResolvedRead[];
  errors: string[];
}
