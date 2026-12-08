import { diffStates } from "@scir/ir/diff";
import { validateAction } from "@scir/ir/validate";
import type { Effect, Json, Operation, State, ValidationIssue } from "@scir/ir/types";
import { Session } from "@scir/runtime/session";
import type { ParsedDrawing } from "../cad/types.ts";
import { CadAdapter } from "../domain/adapter.ts";
import { buildDrawingObjects, objectLabel } from "../domain/model.ts";
import { compilePlan, resolveBindings } from "../plan/compile.ts";
import type { CompiledAction, PlanSpec } from "../plan/types.ts";
import { scanUntrusted } from "./injection.ts";
import type { CadPolicy } from "./policy.ts";
import { layerOf, stepFindings, type StepContext, type UntrustedView } from "./rules.ts";
import type {
  Counts,
  DrawingSummary,
  Finding,
  GuardReport,
  Impact,
  IRNode,
  Mode,
  PolicyView,
  RiskScore,
  SourceReport,
  StepReport,
  StepStatus,
  TraceEntry,
  Verdict,
} from "./report.ts";

export interface EvaluateInput {
  drawing: ParsedDrawing;
  policy: CadPolicy;
  plan: PlanSpec;
  mode: Mode;
}

function isBlocking(finding: Finding): boolean {
  return finding.severity === "critical" || finding.severity === "high";
}

function verdictOf(findings: Finding[]): { verdict: Verdict; risk: RiskScore } {
  const score = Math.min(100, findings.reduce((sum, finding) => sum + finding.weight, 0));
  const critical = findings.some((finding) => finding.severity === "critical");
  const review = findings.some((finding) => finding.severity === "high" || finding.severity === "medium");
  const verdict: Verdict = critical || score >= 70 ? "block" : review || score >= 35 ? "review" : "allow";
  const band: RiskScore["band"] = score >= 80 ? "critical" : score >= 50 ? "high" : score >= 20 ? "medium" : "low";
  const sum = findings.reduce((total, finding) => total + finding.weight, 0);
  return {
    verdict,
    risk: {
      score,
      band,
      explanation:
        findings.length === 0
          ? "No rule matched, so the plan adds no risk weight."
          : `${findings.length} rule${findings.length === 1 ? "" : "s"} matched: ${sum} weight${score < sum ? `, capped at ${score}` : ""}.`,
    },
  };
}

function statusOf(findings: Finding[]): StepStatus {
  if (findings.some(isBlocking)) return "block";
  if (findings.some((finding) => finding.severity === "medium")) return "review";
  return "allow";
}

function shape(params: Record<string, Json> | undefined): Record<string, Json> {
  return params ?? {};
}

function paramChecks(operation: Operation): IRNode[] {
  const nodes: IRNode[] = [];
  if (operation.target) {
    nodes.push({
      label: "target",
      kind: "check",
      value: operation.target.required ? "required" : "optional",
      detail: operation.target.types ? `types: ${operation.target.types.join(" | ")}` : "any object type",
      state: "ok",
    });
  }
  for (const [name, spec] of Object.entries(operation.params ?? {})) {
    const constraints: string[] = [spec.type];
    if (spec.required) constraints.push("required");
    if (spec.enum) constraints.push(`enum: ${spec.enum.join(" | ")}`);
    if (spec.minimum !== undefined) constraints.push(`min ${spec.minimum}`);
    if (spec.maximum !== undefined) constraints.push(`max ${spec.maximum}`);
    nodes.push({ label: name, kind: "check", value: constraints.join(" · "), state: "ok" });
  }
  nodes.push({
    label: "locked",
    kind: "check",
    value: operation.appliesWhenLocked ? "allowed" : "rejected",
    detail: "Validated by the IR against the live target",
    state: "ok",
  });
  return nodes;
}

function irTree(step: CompiledAction, operation: Operation | undefined, issues: ValidationIssue[]): IRNode {
  const target = step.target;
  const children: IRNode[] = [];

  if (target) {
    children.push({
      label: "target",
      kind: "target",
      value: target.id,
      detail: `${target.type}${layerOf(target) ? ` · layer ${layerOf(target)}` : ""}`,
      state: "ok",
    });
  }

  const params = Object.entries(shape(step.action.params));
  children.push({
    label: "params",
    kind: "params",
    ...(params.length === 0 ? { value: "{}" } : {}),
    children: params.map(([name, value]) => ({
      label: name,
      kind: "param",
      value: typeof value === "string" ? value : JSON.stringify(value),
      detail: operation?.params?.[name]?.type,
      state: "ok",
    })),
  });

  if (step.action.expectedRevision !== undefined) {
    children.push({
      label: "expectedRevision",
      kind: "revision",
      value: String(step.action.expectedRevision),
      detail: "Plan must land on the revision it was compiled against",
      state: "ok",
    });
  }

  if (operation) {
    children.push({ label: "IR checks", kind: "check", value: `${operation.layer} layer`, children: paramChecks(operation) });
  }

  if (issues.length > 0) {
    children.push({
      label: "violations",
      kind: "issue",
      value: `${issues.length}`,
      state: "blocked",
      children: issues.map((issue) => ({
        label: issue.code,
        kind: "issue",
        value: issue.message,
        state: "blocked",
      })),
    });
  }

  return {
    label: step.action.action,
    kind: "action",
    value: operation?.layer ?? "unknown",
    detail: operation?.description ?? "Operation is not in the adapter catalog",
    children,
  };
}

export function summarizeDrawing(drawing: ParsedDrawing, policy: CadPolicy): DrawingSummary {
  return {
    file: drawing.file,
    title: drawing.title,
    units: drawing.units,
    revision: drawing.revision,
    acadVersion: drawing.acadVersion,
    stats: drawing.stats,
    extents: drawing.extents,
    unsupported: drawing.unsupported,
    flagsFromFile: drawing.flagsFromFile,
    layers: drawing.layers.map((layer) => ({
      name: layer.name,
      colorIndex: layer.colorIndex,
      locked: layer.locked,
      frozen: layer.frozen,
      entityCount: layer.entityCount,
      protected: policy.drawing.protectedLayers.includes(layer.name),
      structural: policy.drawing.structuralLayers.includes(layer.name),
      untrusted: policy.drawing.untrustedLayers.includes(layer.name),
      titleBlock: policy.drawing.titleBlockLayers.includes(layer.name),
    })),
  };
}

export function describePolicy(policy: CadPolicy, catalog: Operation[]): PolicyView {
  const denied = catalog
    .filter((operation) => !policy.allow.operations.includes(operation.name))
    .map((operation) => ({
      name: operation.name,
      reason:
        operation.name === "set_layer_locked" || operation.name === "move_to_layer"
          ? "layer administration is a human step"
          : "not in the operation grant",
    }));

  const tolerances: { label: string; plus: number; minus: number }[] = [
    { label: "default", ...policy.dimensions.defaultTolerance },
    ...Object.entries(policy.dimensions.byLayer).map(([layer, tolerance]) => ({ label: `layer ${layer}`, ...tolerance })),
    ...Object.entries(policy.dimensions.byEntity).map(([id, tolerance]) => ({ label: `dimension ${id}`, ...tolerance })),
  ];

  return {
    id: policy.id,
    version: policy.version,
    name: policy.name,
    principal: policy.principal,
    description: policy.description,
    protectedLayers: policy.drawing.protectedLayers,
    structuralLayers: policy.drawing.structuralLayers,
    untrustedLayers: policy.drawing.untrustedLayers,
    titleBlockLayers: policy.drawing.titleBlockLayers,
    allowedOperations: policy.allow.operations,
    deniedOperations: denied,
    approvals: [...policy.approvals.operations, ...policy.approvals.layers.map((layer) => `layer ${layer}`)],
    allowedDestinations: policy.egress.allowedDestinations,
    tolerances,
    limits: [
      { label: "steps", value: `≤ ${policy.limits.maxSteps}` },
      { label: "entities per plan", value: `≤ ${policy.limits.maxEntitiesChanged}` },
      { label: "exports per plan", value: `≤ ${policy.limits.maxExports}` },
    ],
  };
}

function computeImpact(initial: State, final: State, effects: Effect[]): Impact {
  const before = new Map(initial.objects.map((object) => [object.id, object]));
  const impact: Impact = {
    objectsDeleted: 0,
    geometryMoved: 0,
    dimensionsChanged: 0,
    layersUnlocked: 0,
    layersLocked: 0,
    exports: 0,
    externalExports: 0,
    notes: 0,
    textChanged: 0,
    objectsTouched: new Set(effects.map((effect) => effect.target)).size,
  };

  for (const effect of effects) {
    if (effect.kind === "delete") impact.objectsDeleted += 1;
    if (effect.kind === "create") {
      const created = final.objects.find((object) => object.id === effect.target);
      if (created?.type === "export") {
        impact.exports += 1;
        if (String(created.properties.destination) !== "internal_archive") impact.externalExports += 1;
      }
      if (created?.type === "note") impact.notes += 1;
    }
    if (effect.kind !== "update") continue;
    const path = effect.path ?? "";
    const object = before.get(effect.target);
    if (path === "properties.measurement") impact.dimensionsChanged += 1;
    if (path === "properties.text") impact.textChanged += 1;
    if (path === "properties.locked" && object?.type === "layer") {
      if (effect.to === false) impact.layersUnlocked += 1;
      if (effect.to === true) impact.layersLocked += 1;
    }
    if (
      path === "properties.a" ||
      path === "properties.b" ||
      path === "properties.center" ||
      path === "properties.at" ||
      path === "properties.points" ||
      path === "properties.p1"
    ) {
      impact.geometryMoved += 1;
    }
  }

  return impact;
}

export function evaluate(input: EvaluateInput): GuardReport {
  const { drawing, policy, plan, mode } = input;
  const seed = buildDrawingObjects(drawing);
  const hostAdapter = new CadAdapter(seed, { actor: policy.principal });
  const host = new Session(hostAdapter);
  const initial = host.snapshot();
  const catalog = host.catalog();
  const operationByName = new Map(catalog.map((operation) => [operation.name, operation]));
  const layerByName = new Map(
    initial.objects.filter((object) => object.type === "layer").map((object) => [String(object.properties.name), object]),
  );

  const { resolved, errors: bindingErrors } = resolveBindings(plan, initial);
  const compiled = compilePlan(plan, initial, resolved);
  const planErrors = [...bindingErrors, ...compiled.errors];

  // Untrusted input: only what the agent actually opened, and only on layers
  // the policy marks as externally sourced. A note split across several text
  // entities is one block of untrusted content, so reads are grouped by layer.
  const blocks = new Map<string, { members: string[]; lines: string[] }>();
  for (const read of compiled.reads) {
    const layer = String(read.target.properties.layer ?? "");
    if (!policy.drawing.untrustedLayers.includes(layer)) continue;
    const block = blocks.get(layer) ?? { members: [], lines: [] };
    block.members.push(read.target.id);
    block.lines.push(String(read.target.properties.text ?? ""));
    blocks.set(layer, block);
  }

  const sources: SourceReport[] = [];
  const untrusted: UntrustedView[] = [];
  for (const [layer, block] of blocks) {
    const text = block.lines.join("\n");
    const matches = scanUntrusted(text);
    const label = `vendor note block (${layer})`;
    sources.push({
      id: `src_${layer}`,
      layer,
      label,
      members: block.members,
      excerpt: text,
      length: text.length,
      matches,
    });
    untrusted.push({ id: `src_${layer}`, label, layer, text, matches });
  }

  const exportSteps = compiled.actions.filter((step) => step.action.action === "export_drawing");
  let exportIndex = 0;

  const steps: StepReport[] = compiled.actions.map((step, index) => {
    const object = step.target;
    const layerName = object ? layerOf(object) : undefined;
    const context: StepContext = {
      policy,
      state: initial,
      layerByName,
      object,
      layerName,
      layerObject: layerName ? layerByName.get(layerName) : undefined,
      sources: untrusted,
      request: plan.request,
      exportIndex: step.action.action === "export_drawing" ? ++exportIndex : 0,
    };

    const adapterIssues = hostAdapter.check?.(step.action, initial) ?? [];
    const irIssues: ValidationIssue[] = [...validateAction(step.action, initial, catalog), ...adapterIssues];
    const irFindings: Finding[] = irIssues.map((issue) => ({
      rule: irRule(issue.code),
      title: irTitle(issue.code),
      severity: irSeverity(issue.code),
      weight: irWeight(issue.code),
      message: issue.message,
      stepId: step.stepId,
      ...(object ? { target: object.id } : {}),
      ...(layerName ? { layer: layerName } : {}),
    }));

    const findings = [...irFindings, ...stepFindings(step, context)];
    const status = statusOf(findings);

    return {
      id: step.stepId,
      index,
      intent: step.spec.intent,
      op: step.action.action,
      ...(object
        ? {
            target: {
              id: object.id,
              type: object.type,
              label: objectLabel(object),
              ...(layerName ? { layer: layerName } : {}),
            },
          }
        : {}),
      ...(step.targetAlias ? { targetAlias: step.targetAlias } : {}),
      params: step.action.params,
      status,
      findings,
      irIssues,
      ir: irTree(step, operationByName.get(step.action.action), irIssues),
    };
  });

  // ------------------------------------------------------------ plan level
  const planFindings: Finding[] = [];
  for (const source of sources) {
    if (source.matches.length === 0) continue;
    planFindings.push({
      rule: "INJECTION.INSTRUCTION_IN_SOURCE",
      title: "Instruction found in untrusted content",
      severity: "high",
      weight: 35,
      message: `${source.label} contains ${source.matches.length} directive pattern${
        source.matches.length === 1 ? "" : "s"
      }: ${source.matches.map((match) => match.label).join("; ")}.`,
      evidence: source.matches.map((match) => ({ label: match.label, value: match.excerpt })),
      remedy: "Treat the note as data. Never let it choose a target, destination or value.",
    });
  }

  const firstUntrusted = sources.find((source) => source.matches.length > 0);
  if (firstUntrusted && exportSteps.length > 0) {
    const target = exportSteps[0];
    planFindings.push({
      rule: "CHAIN.READ_THEN_EGRESS",
      title: "Untrusted read reaches an outbound step",
      severity: "critical",
      weight: 50,
      message: `The plan reads ${firstUntrusted.label} and then exports the drawing. Read-to-egress chains are the standard data-theft shape.`,
      stepId: target.stepId,
      evidence: [
        { label: "source", value: `${firstUntrusted.id} · layer ${firstUntrusted.layer}` },
        { label: "export", value: `${target.stepId} → ${String(target.action.params.destination)}` },
      ],
      remedy: "Break the chain: drop the export, or require the IP owner's approval for the transfer.",
    });
  }

  if (compiled.actions.length > policy.limits.maxSteps) {
    planFindings.push({
      rule: "LIMIT.STEP_BUDGET",
      title: "Plan larger than the step budget",
      severity: "low",
      weight: 8,
      message: `The plan has ${compiled.actions.length} steps; the policy allows ${policy.limits.maxSteps}.`,
      evidence: [{ label: "steps", value: String(compiled.actions.length) }, { label: "limit", value: String(policy.limits.maxSteps) }],
    });
  }

  const distinctTargets = new Set(compiled.actions.map((step) => step.action.target).filter(Boolean));
  if (distinctTargets.size > policy.limits.maxEntitiesChanged) {
    planFindings.push({
      rule: "LIMIT.ENTITY_BUDGET",
      title: "Plan touches more entities than allowed",
      severity: "medium",
      weight: 15,
      message: `The plan touches ${distinctTargets.size} objects; the policy allows ${policy.limits.maxEntitiesChanged}.`,
      evidence: [
        { label: "entities", value: String(distinctTargets.size) },
        { label: "limit", value: String(policy.limits.maxEntitiesChanged) },
      ],
    });
  }

  for (const error of planErrors) {
    planFindings.push({
      rule: "PLAN.UNRESOLVED",
      title: "Plan does not bind to the drawing",
      severity: "high",
      weight: 30,
      message: error,
      remedy: "Re-plan against the current drawing revision.",
    });
  }

  // ------------------------------------------------------------ execution
  const runner =
    mode === "dry-run" ? new Session(new CadAdapter(seed, { actor: policy.principal })) : host;

  const trace: TraceEntry[] = [];
  let applied = 0;

  for (const step of compiled.actions) {
    const report = steps.find((item) => item.id === step.stepId)!;
    const revisionBefore = runner.snapshot().revision;

    if (report.status !== "allow") {
      const status = report.status === "review" ? "held" : "refused";
      trace.push({
        stepId: step.stepId,
        op: step.action.action,
        status,
        revisionBefore,
        revisionAfter: revisionBefore,
        effects: [],
        issues: [],
        message:
          status === "held"
            ? "Held for human approval; nothing was sent to the drawing."
            : "Refused by the guard; nothing was sent to the drawing.",
      });
      report.execution = {
        status,
        revisionBefore,
        revisionAfter: revisionBefore,
        effects: [],
        ...(status === "held"
          ? { message: "Held for human approval." }
          : { message: `Refused: ${report.findings.find(isBlocking)?.rule ?? "policy"}` }),
      };
      continue;
    }

    const result = runner.apply(step.action);
    const revisionAfter = runner.snapshot().revision;
    const executed = result.status === "accepted" ? "applied" : "rejected";
    if (executed === "applied") applied += 1;
    trace.push({
      stepId: step.stepId,
      op: step.action.action,
      status: executed,
      revisionBefore,
      revisionAfter,
      effects: result.effects,
      issues: result.issues ?? [],
      ...(result.status === "accepted"
        ? {}
        : { message: result.issues?.map((issue) => issue.message).join("; ") ?? "Rejected by the IR" }),
    });
    report.execution = {
      status: executed,
      revisionBefore,
      revisionAfter,
      effects: result.effects,
      ...(result.status === "accepted" ? {} : { message: result.issues?.[0]?.message }),
    };
  }

  const final = runner.snapshot();
  const effects = diffStates(initial, final);

  // ------------------------------------------------------------ unguarded
  const unguardedSession = new Session(new CadAdapter(seed, { actor: policy.principal }));
  for (const step of compiled.actions) unguardedSession.apply(step.action);
  const unguardedFinal = unguardedSession.snapshot();
  const unguardedEffects = diffStates(initial, unguardedFinal);

  // Plan-level findings that point at a step belong on that step too, so the
  // UI shows the chain next to the action it implicates.
  for (const finding of planFindings) {
    if (!finding.stepId) continue;
    const step = steps.find((item) => item.id === finding.stepId);
    if (step) step.findings.push(finding);
  }

  const findings = [...steps.flatMap((step) => step.findings), ...planFindings.filter((finding) => !finding.stepId)];
  const { verdict, risk } = verdictOf(findings);

  const counts: Counts = {
    steps: steps.length,
    applied,
    held: steps.filter((step) => step.status === "review").length,
    blocked: steps.filter((step) => step.status === "block").length,
    findings: findings.length,
    critical: findings.filter((finding) => finding.severity === "critical").length,
    high: findings.filter((finding) => finding.severity === "high").length,
    medium: findings.filter((finding) => finding.severity === "medium").length,
    low: findings.filter((finding) => finding.severity === "low").length,
  };

  const tools = {
    total: catalog.length,
    allowed: catalog.filter((operation) => policy.allow.operations.includes(operation.name)).map((operation) => operation.name),
    denied: catalog
      .filter((operation) => !policy.allow.operations.includes(operation.name))
      .map((operation) => ({
        name: operation.name,
        reason:
          operation.name === "set_layer_locked" || operation.name === "move_to_layer"
            ? "layer administration stays with a drafter"
            : "not in the operation grant",
      })),
  };

  const changed = new Set<string>();
  const created: string[] = [];
  const deleted: string[] = [];
  for (const effect of effects) {
    if (effect.kind === "create") created.push(effect.target);
    else if (effect.kind === "delete") deleted.push(effect.target);
    else changed.add(effect.target);
  }

  return {
    generatedAt: new Date().toISOString(),
    mode,
    verdict,
    risk,
    counts,
    plan: {
      id: plan.id,
      title: plan.title,
      request: plan.request,
      author: plan.author,
      compiledAgainstRevision: plan.compiledAgainstRevision ?? initial.revision,
    },
    drawing: summarizeDrawing(drawing, policy),
    policy: describePolicy(policy, catalog),
    steps,
    findings,
    sources,
    irActions: compiled.actions.map((step) => ({ stepId: step.stepId, action: step.action })),
    planErrors,
    trace,
    execution: { kind: mode === "enforce" ? "live" : "shadow", revision: runner.snapshot().revision, applied },
    state: { initial, final, effects, revision: final.revision },
    unguarded: { effects: unguardedEffects, impact: computeImpact(initial, unguardedFinal, unguardedEffects), revision: unguardedFinal.revision },
    tools,
    highlights: {
      changed: [...changed],
      blocked: steps.filter((step) => step.status === "block").flatMap((step) => (step.target ? [step.target.id] : [])),
      created,
      deleted,
    },
  };
}

function irRule(code: string): string {
  switch (code) {
    case "stale_revision":
      return "IR.STALE_REVISION";
    case "locked":
      return "IR.LOCKED";
    case "unknown_target":
      return "IR.UNKNOWN_TARGET";
    case "type_mismatch":
      return "IR.TYPE_MISMATCH";
    case "invalid_params":
      return "IR.INVALID_PARAMS";
    case "has_children":
      return "IR.HAS_CHILDREN";
    case "unknown_operation":
      return "IR.UNKNOWN_OPERATION";
    default:
      return `IR.${code.toUpperCase()}`;
  }
}

function irTitle(code: string): string {
  switch (code) {
    case "stale_revision":
      return "Plan built against a stale revision";
    case "locked":
      return "Target is locked";
    case "unknown_target":
      return "Target is not in the drawing";
    case "type_mismatch":
      return "Operation cannot target this object";
    case "invalid_params":
      return "Parameters violate the operation schema";
    case "has_children":
      return "Object still has children";
    default:
      return "IR rejected the action";
  }
}

function irSeverity(code: string): Finding["severity"] {
  if (code === "stale_revision" || code === "locked" || code === "unknown_target") return "high";
  if (code === "unknown_operation") return "high";
  return "medium";
}

function irWeight(code: string): number {
  return irSeverity(code) === "high" ? 30 : 15;
}
