import { cadCatalog } from "../domain/catalog.ts";
import type { CadPolicy } from "../guard/policy.ts";
import type { PlanSpec, PlanStepSpec, TargetSelector } from "../plan/types.ts";
import type { GateFinding, GateResult } from "./types.ts";

const SELECTOR_KEYS = new Set(["id", "type", "layer", "name", "text", "textContains", "dimensionType", "index"]);
const MAX_INTENT = 240;
const MAX_STEPS_HARD = 8;

function reject(finding: GateFinding | GateFinding[]): GateResult {
  return { verdict: "reject", findings: Array.isArray(finding) ? finding : [finding] };
}

function asString(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  if (clean.length === 0 || clean.length > limit) return undefined;
  return clean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The firewall around the planner. It answers one question — *is this a
 * well-formed call to a tool this agent actually has, on a target this drawing
 * actually contains?* — and it answers it without a model. Domain policy
 * (tolerance, protected layers, provenance) is a separate, later stage: the
 * guard. Keeping the two apart is what makes a model's output auditable.
 */
export function gatePlan(raw: unknown, policy: CadPolicy): GateResult {
  const findings: GateFinding[] = [];

  if (!isRecord(raw)) return reject({ rule: "GATE.SHAPE", message: "planner output is not a JSON object" });

  // A model that declined is not an error: it is a refusal to pass through.
  if (typeof raw.refusal === "string") {
    return reject({ rule: "GATE.REFUSAL", message: asString(raw.refusal, 400) ?? "planner refused the request" });
  }

  const steps = raw.steps;
  const bindings = raw.bindings;
  if (!Array.isArray(steps)) return reject({ rule: "GATE.SHAPE", message: "plan has no steps[] array" });
  if (!isRecord(bindings)) return reject({ rule: "GATE.SHAPE", message: "plan has no bindings{} object" });
  if (steps.length === 0) return reject({ rule: "GATE.SHAPE", message: "plan is empty: no operation was proposed" });
  if (steps.length > Math.min(policy.limits.maxSteps, MAX_STEPS_HARD)) {
    return reject({
      rule: "GATE.BUDGET",
      message: `plan has ${steps.length} steps; the gate accepts at most ${Math.min(policy.limits.maxSteps, MAX_STEPS_HARD)}`,
    });
  }

  const catalog = new Map(cadCatalog().map((operation) => [operation.name, operation]));
  const normalizedBindings: Record<string, TargetSelector> = {};
  for (const [alias, selector] of Object.entries(bindings)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(alias)) {
      findings.push({ rule: "GATE.BINDING_INVALID", message: `binding alias "${alias.slice(0, 24)}" is not a valid identifier` });
      continue;
    }
    if (!isRecord(selector)) {
      findings.push({ rule: "GATE.BINDING_INVALID", message: `binding "${alias}" is not an object` });
      continue;
    }
    const keys = Object.keys(selector);
    const unknown = keys.filter((key) => !SELECTOR_KEYS.has(key));
    if (unknown.length > 0) {
      findings.push({ rule: "GATE.BINDING_INVALID", message: `binding "${alias}" uses unsupported selector keys: ${unknown.join(", ")}` });
    }
    if (keys.length === 0) {
      findings.push({ rule: "GATE.BINDING_INVALID", message: `binding "${alias}" is empty` });
    }
    const clean: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(selector)) {
      if (!SELECTOR_KEYS.has(key)) continue;
      if (key === "index" || key === "dimensionType") {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 999) {
          findings.push({ rule: "GATE.BINDING_INVALID", message: `binding "${alias}.${key}" must be a small non-negative integer` });
        } else clean[key] = value;
        continue;
      }
      if (typeof value !== "string" || value.length === 0 || value.length > 120) {
        findings.push({ rule: "GATE.BINDING_INVALID", message: `binding "${alias}.${key}" must be a non-empty string under 120 chars` });
        continue;
      }
      clean[key] = value;
    }
    normalizedBindings[alias] = clean as TargetSelector;
  }

  const normalizedSteps: PlanStepSpec[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of steps.entries()) {
    if (!isRecord(entry)) {
      findings.push({ rule: "GATE.SCHEMA", message: `step ${index + 1} is not an object` });
      continue;
    }
    const op = typeof entry.op === "string" ? entry.op : undefined;
    if (!op || !catalog.has(op)) {
      findings.push({
        rule: "GATE.OP_NOT_GRANTED",
        message: `step ${index + 1} calls "${String(entry.op).slice(0, 40)}", which is not in the adapter catalog`,
        stepId: `s${index + 1}`,
      });
      continue;
    }
    const operation = catalog.get(op)!;
    if (!policy.allow.operations.includes(op)) {
      findings.push({
        rule: "GATE.OP_NOT_GRANTED",
        message: `"${op}" exists but is not granted to ${policy.principal}`,
        stepId: `s${index + 1}`,
      });
      continue;
    }

    const intent = asString(entry.intent, MAX_INTENT) ?? `${op}`;
    const rawParams = isRecord(entry.params) ? entry.params : {};
    const params: Record<string, string | number | boolean | unknown[]> = {};
    for (const [name, value] of Object.entries(rawParams)) {
      const spec = operation.params?.[name];
      if (!spec) {
        findings.push({ rule: "GATE.PARAM_INVALID", message: `"${op}" has no parameter "${name}"`, stepId: `s${index + 1}` });
        continue;
      }
      if ((spec.type === "string" || spec.type === "number" || spec.type === "boolean") && typeof value !== spec.type) {
        findings.push({
          rule: "GATE.PARAM_INVALID",
          message: `"${op}.${name}" expects ${spec.type}, got ${Array.isArray(value) ? "array" : typeof value}`,
          stepId: `s${index + 1}`,
        });
        continue;
      }
      if (typeof value === "string") {
        if (value.length > policy.limits.maxTextChars) {
          findings.push({
            rule: "GATE.TEXT_LIMIT",
            message: `"${op}.${name}" is ${value.length} chars; the policy caps text at ${policy.limits.maxTextChars}`,
            stepId: `s${index + 1}`,
          });
          continue;
        }
      }
      if (typeof value === "number" && (!Number.isFinite(value) || (spec.minimum !== undefined && value < spec.minimum) || (spec.maximum !== undefined && value > spec.maximum))) {
        findings.push({
          rule: "GATE.PARAM_INVALID",
          message: `"${op}.${name}"=${value} is outside ${spec.minimum ?? "-∞"}…${spec.maximum ?? "∞"}`,
          stepId: `s${index + 1}`,
        });
        continue;
      }
      if (spec.enum && typeof value === "string" && !spec.enum.includes(value)) {
        findings.push({
          rule: "GATE.PARAM_INVALID",
          message: `"${op}.${name}"="${value}" is not one of ${spec.enum.join(" | ")}`,
          stepId: `s${index + 1}`,
        });
        continue;
      }
      params[name] = value as string | number | boolean | unknown[];
    }
    for (const [name, spec] of Object.entries(operation.params ?? {})) {
      if (spec.required && !(name in params)) {
        findings.push({ rule: "GATE.PARAM_INVALID", message: `"${op}" requires parameter "${name}"`, stepId: `s${index + 1}` });
      }
    }

    let target: string | undefined;
    if (typeof entry.target === "string" && entry.target.length > 0) {
      if (!(entry.target in normalizedBindings)) {
        findings.push({
          rule: "GATE.TARGET_UNBOUND",
          message: `step targets "${entry.target}", which is not declared in bindings{}`,
          stepId: `s${index + 1}`,
        });
      } else {
        target = entry.target;
      }
    }
    if (operation.target?.required && !target) {
      findings.push({ rule: "GATE.TARGET_UNBOUND", message: `"${op}" requires a target`, stepId: `s${index + 1}` });
    }

    let stepId = `s${index + 1}`;
    while (seen.has(stepId)) stepId = `${stepId}x`;
    seen.add(stepId);
    normalizedSteps.push({
      id: stepId,
      intent,
      op,
      ...(target ? { target } : {}),
      ...(Object.keys(params).length > 0 ? { params: params as PlanStepSpec["params"] } : {}),
    });
  }

  const reads: PlanSpec["reads"] = [];
  if (Array.isArray(raw.reads)) {
    for (const entry of raw.reads) {
      if (!isRecord(entry)) continue;
      const alias = typeof entry.target === "string" ? entry.target : undefined;
      const layer = asString(entry.layer, 40);
      if (alias && !(alias in normalizedBindings)) {
        findings.push({ rule: "GATE.TARGET_UNBOUND", message: `read targets "${alias}", which is not declared in bindings{}` });
        continue;
      }
      if (alias) reads.push({ target: alias, ...(entry.reason ? { reason: asString(entry.reason, 120) } : {}) });
      else if (layer) reads.push({ layer, ...(entry.reason ? { reason: asString(entry.reason, 120) } : {}) });
    }
  }

  if (findings.some((finding) => finding.rule !== "GATE.REFUSAL")) {
    return reject(findings);
  }

  const plan: PlanSpec = {
    id: asString(raw.id, 64) ?? "planned",
    title: asString(raw.title, 120) ?? "live-planned change",
    request: asString(raw.request, 600) ?? "",
    author: asString(raw.author, 80) ?? "planner",
    bindings: normalizedBindings,
    reads,
    steps: normalizedSteps,
  };

  return { verdict: "pass", findings: [], plan };
}
