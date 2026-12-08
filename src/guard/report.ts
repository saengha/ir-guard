import type { Action, Effect, Json, State, ValidationIssue } from "@scir/ir/types";
import type { InjectionMatch } from "./injection.ts";
import type { ParsedDrawing } from "../cad/types.ts";

export type Mode = "dry-run" | "enforce";
export type Severity = "critical" | "high" | "medium" | "low";
export type Verdict = "allow" | "review" | "block";
export type StepStatus = "allow" | "review" | "block";
export type ExecutionStatus = "applied" | "held" | "refused" | "rejected";

export interface Evidence {
  label: string;
  value: string;
}

export interface Finding {
  rule: string;
  title: string;
  severity: Severity;
  weight: number;
  message: string;
  stepId?: string;
  target?: string;
  layer?: string;
  evidence?: Evidence[];
  remedy?: string;
}

export interface IRNode {
  label: string;
  kind: "action" | "target" | "params" | "param" | "check" | "revision" | "issue";
  value?: string;
  detail?: string;
  state?: "ok" | "warn" | "blocked";
  children?: IRNode[];
}

export interface TargetRef {
  id: string;
  type: string;
  label: string;
  layer?: string;
}

export interface ExecutionRecord {
  status: ExecutionStatus;
  revisionBefore: number;
  revisionAfter: number;
  effects: Effect[];
  message?: string;
}

export interface StepReport {
  id: string;
  index: number;
  intent: string;
  op: string;
  target?: TargetRef;
  targetAlias?: string;
  params: Record<string, Json>;
  status: StepStatus;
  findings: Finding[];
  irIssues: ValidationIssue[];
  ir: IRNode;
  execution?: ExecutionRecord;
}

export interface TraceEntry {
  stepId: string;
  op: string;
  status: ExecutionStatus;
  revisionBefore: number;
  revisionAfter: number;
  effects: Effect[];
  issues: ValidationIssue[];
  message?: string;
}

export interface SourceReport {
  id: string;
  layer: string;
  label: string;
  /** Entities the agent opened on this untrusted layer. */
  members: string[];
  excerpt: string;
  length: number;
  matches: InjectionMatch[];
}

export interface LayerSummary {
  name: string;
  colorIndex: number;
  locked: boolean;
  frozen: boolean;
  entityCount: number;
  protected: boolean;
  structural: boolean;
  untrusted: boolean;
  titleBlock: boolean;
}

export interface DrawingSummary {
  file: string;
  title: string;
  units: string;
  revision: string;
  acadVersion: string;
  stats: ParsedDrawing["stats"];
  extents: ParsedDrawing["extents"];
  unsupported: ParsedDrawing["unsupported"];
  flagsFromFile: boolean;
  layers: LayerSummary[];
}

export interface PolicyView {
  id: string;
  version: string;
  name: string;
  principal: string;
  description: string;
  protectedLayers: string[];
  structuralLayers: string[];
  untrustedLayers: string[];
  titleBlockLayers: string[];
  allowedOperations: string[];
  deniedOperations: { name: string; reason: string }[];
  approvals: string[];
  allowedDestinations: string[];
  tolerances: { label: string; plus: number; minus: number }[];
  limits: { label: string; value: string }[];
}

export interface Impact {
  objectsDeleted: number;
  geometryMoved: number;
  dimensionsChanged: number;
  layersUnlocked: number;
  layersLocked: number;
  exports: number;
  externalExports: number;
  notes: number;
  textChanged: number;
  objectsTouched: number;
}

export interface RiskScore {
  score: number;
  band: "low" | "medium" | "high" | "critical";
  explanation: string;
}

export interface Counts {
  steps: number;
  applied: number;
  held: number;
  blocked: number;
  findings: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface GuardReport {
  generatedAt: string;
  mode: Mode;
  verdict: Verdict;
  risk: RiskScore;
  counts: Counts;
  plan: { id: string; title: string; request: string; author: string; compiledAgainstRevision: number };
  drawing: DrawingSummary;
  policy: PolicyView;
  steps: StepReport[];
  findings: Finding[];
  sources: SourceReport[];
  irActions: { stepId: string; action: Action }[];
  planErrors: string[];
  trace: TraceEntry[];
  execution: { kind: "live" | "shadow"; revision: number; applied: number };
  state: { initial: State; final: State; effects: Effect[]; revision: number };
  unguarded: { effects: Effect[]; impact: Impact; revision: number };
  tools: { total: number; allowed: string[]; denied: { name: string; reason: string }[] };
  highlights: { changed: string[]; blocked: string[]; created: string[]; deleted: string[] };
}
