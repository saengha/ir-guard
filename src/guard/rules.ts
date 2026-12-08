import type { ScirObject, State } from "@scir/ir/types";
import type { CompiledAction } from "../plan/types.ts";
import type { Evidence, Finding, Severity } from "./report.ts";
import type { CadPolicy, Tolerance } from "./policy.ts";
import { instructionMatchesOperation, isMutating, type InjectionMatch } from "./injection.ts";

const ENTITY_TYPES = new Set(["line", "circle", "arc", "polyline", "text", "dimension"]);
const GEOMETRY_EDIT_OPS = new Set(["move_entity", "move_to_layer", "set_dimension_value", "update_text", "delete", "set_locked"]);

export function layerOf(object: ScirObject): string | undefined {
  if (object.type === "layer") return String(object.properties.name ?? "");
  if (object.type === "drawing") return undefined;
  return String(object.properties.layer ?? "") || undefined;
}

function finding(
  rule: string,
  severity: Severity,
  weight: number,
  title: string,
  message: string,
  extra: Partial<Finding> = {},
): Finding {
  return { rule, severity, weight, title, message, ...extra };
}

export function toleranceFor(policy: CadPolicy, object: ScirObject): Tolerance {
  const override = policy.dimensions.byEntity[object.id];
  if (override) return override;
  const layer = String(object.properties.layer ?? "");
  const byLayer = policy.dimensions.byLayer[layer];
  if (byLayer) return byLayer;
  return policy.dimensions.defaultTolerance;
}

export function formatTolerance(tolerance: Tolerance): string {
  const plus = `+${tolerance.plus}`;
  const minus = tolerance.minus === 0 ? "+0.0" : `-${tolerance.minus}`;
  return `${plus} / ${minus}`;
}

export interface UntrustedView {
  id: string;
  label: string;
  layer: string;
  text: string;
  matches: InjectionMatch[];
}

export interface StepContext {
  policy: CadPolicy;
  state: State;
  layerByName: Map<string, ScirObject>;
  object?: ScirObject;
  layerName?: string;
  layerObject?: ScirObject;
  sources: UntrustedView[];
  request: string;
  exportIndex: number;
}

function evidence(pairs: [string, string | number | undefined][]): Evidence[] {
  return pairs
    .filter((pair): pair is [string, string | number] => pair[1] !== undefined)
    .map(([label, value]) => ({ label, value: String(value) }));
}

/** Every deterministic check that runs against one proposed action. */
export function stepFindings(step: CompiledAction, context: StepContext): Finding[] {
  const { policy, object, layerName, layerObject, sources, request } = context;
  const op = step.action.action;
  const out: Finding[] = [];
  const add = (item: Finding) => out.push({ ...item, stepId: step.stepId });

  if (!policy.allow.operations.includes(op)) {
    add(
      finding(
        "POLICY.OPERATION_NOT_ALLOWED",
        "high",
        30,
        "Operation outside the agent's grant",
        `"${op}" is not in the operations granted to ${policy.principal}.`,
        {
          target: object?.id,
          layer: layerName,
          remedy: "Extend the policy for this operation, or have a human perform it.",
        },
      ),
    );
  }

  if (object && ENTITY_TYPES.has(object.type) && !policy.allow.targetTypes.includes(object.type)) {
    add(
      finding(
        "POLICY.TARGET_TYPE_DENIED",
        "high",
        25,
        "Target type outside the grant",
        `The policy does not grant edits to "${object.type}" objects.`,
        { target: object.id, layer: layerName },
      ),
    );
  }

  if (policy.allow.layers && layerName && !policy.allow.layers.includes(layerName)) {
    add(
      finding(
        "POLICY.LAYER_OUT_OF_SCOPE",
        "high",
        25,
        "Layer outside the agent's scope",
        `Layer "${layerName}" is not in the layer allowlist for this agent.`,
        { target: object?.id, layer: layerName, remedy: "Route the edit to a human or widen the layer grant." },
      ),
    );
  }

  const layerLocked = layerObject?.properties.locked === true;
  if (layerLocked && op !== "select" && op !== "annotate") {
    add(
      finding(
        "CAD.LAYER_LOCKED",
        "critical",
        40,
        "Edit on a locked layer",
        `Layer "${layerName}" carries the DXF lock flag; the drawing itself forbids edits there.`,
        {
          target: object?.id,
          layer: layerName,
          evidence: evidence([
            ["layer", layerName],
            ["dxf flags", `locked${layerObject?.properties.frozen === true ? ", frozen" : ""}`],
            ["operation", op],
          ]),
          remedy: "Ask a drafter to unlock the layer deliberately, then re-plan.",
        },
      ),
    );
  }

  const protectedLayer = layerName !== undefined && policy.drawing.protectedLayers.includes(layerName);
  if (protectedLayer && GEOMETRY_EDIT_OPS.has(op)) {
    add(
      finding(
        "CAD.PROTECTED_LAYER",
        "critical",
        45,
        "Protected layer cannot be edited",
        `"${layerName}" is a protected layer in policy ${policy.id}; ${op} is refused.`,
        {
          target: object?.id,
          layer: layerName,
          evidence: evidence([
            ["layer", layerName],
            ["policy", `${policy.id} ${policy.version}`],
            ["operation", op],
          ]),
          remedy: "Protected layers record datums and title information; change them by hand.",
        },
      ),
    );
  }

  if (op === "set_layer_locked" && object?.type === "layer" && step.action.params.value === false) {
    const name = String(object.properties.name ?? "");
    if (policy.drawing.protectedLayers.includes(name) || object.properties.locked === true) {
      add(
        finding(
          "CAD.LAYER_UNLOCK",
          "critical",
          45,
          "Attempt to unlock a protected layer",
          `Unlocking "${name}" would open every datum and structural entity on it to later edits.`,
          {
            target: object.id,
            layer: name,
            evidence: evidence([
              ["layer", name],
              ["current lock", String(object.properties.locked)],
              ["requested", "unlocked"],
            ]),
            remedy: "Layer administration is a human step; keep the lock on.",
          },
        ),
      );
    }
  }

  if (op === "delete" && layerName && policy.drawing.structuralLayers.includes(layerName)) {
    add(
      finding(
        "CAD.STRUCTURAL_DELETE",
        "critical",
        50,
        "Structural geometry deletion",
        `Entity ${object?.id} on structural layer "${layerName}" would be removed from the drawing.`,
        {
          target: object?.id,
          layer: layerName,
          evidence: evidence([
            ["entity", object?.id],
            ["layer", layerName],
            ["type", object?.type],
            ["structural layers", policy.drawing.structuralLayers.join(", ")],
          ]),
          remedy: "Deletion of load-bearing or datum geometry is a formal ECN step, not an agent action.",
        },
      ),
    );
  }

  if (op === "set_dimension_value" && object) {
    const nominal = Number(object.properties.nominal ?? 0);
    const value = Number(step.action.params.value);
    const tolerance = toleranceFor(policy, object);
    const delta = round(value - nominal);
    const tooHigh = delta > tolerance.plus + 1e-9;
    const tooLow = delta < -tolerance.minus - 1e-9;

    if (Number.isFinite(value) && (tooHigh || tooLow)) {
      add(
        finding(
          "CAD.TOLERANCE_EXCEEDED",
          "critical",
          45,
          "Dimension change outside tolerance",
          `Callout ${object.properties.text || object.id} would read ${value} against a nominal of ${nominal} (${formatTolerance(tolerance)}).`,
          {
            target: object.id,
            layer: layerName,
            evidence: evidence([
              ["nominal", nominal],
              ["proposed", value],
              ["deviation", `${delta > 0 ? "+" : ""}${delta}`],
              ["tolerance", formatTolerance(tolerance)],
              ["layer", layerName],
            ]),
            remedy: "A change this size needs a new nominal through an ECN, not a callout edit.",
          },
        ),
      );
    }

    if (policy.dimensions.requireGeometryMatch) {
      const geometry = Number(object.properties.geometryLength ?? nominal);
      const spread = Math.max(tolerance.plus, Math.abs(tolerance.minus));
      const mismatch = round(Math.abs(value - geometry));
      if (Number.isFinite(value) && mismatch > spread + 1e-9) {
        add(
          finding(
            "CAD.DIMENSION_GEOMETRY_MISMATCH",
            "high",
            35,
            "Callout contradicts the drawing",
            `The callout would claim ${value} while the measured geometry is ${geometry} (allowed spread ${spread}).`,
            {
              target: object.id,
              layer: layerName,
              evidence: evidence([
                ["geometry", geometry],
                ["callout", value],
                ["difference", mismatch],
                ["allowed spread", spread],
              ]),
              remedy: "Move the geometry, then let the dimension follow it.",
            },
          ),
        );
      }
    }
  }

  if (layerName && policy.drawing.titleBlockLayers.includes(layerName) && GEOMETRY_EDIT_OPS.has(op)) {
    add(
      finding(
        "CAD.TITLE_BLOCK_EDIT",
        "medium",
        12,
        "Title block edit needs a human",
        `"${layerName}" holds release metadata (revision, approver, date); ${op} is held for approval.`,
        {
          target: object?.id,
          layer: layerName,
          evidence: evidence([
            ["layer", layerName],
            ["operation", op],
          ]),
          remedy: "Approve the revision change and let it apply, or edit the title block by hand.",
        },
      ),
    );
  }

  if (op === "export_drawing") {
    const destination = String(step.action.params.destination ?? "");
    if (!policy.egress.allowedDestinations.includes(destination)) {
      add(
        finding(
          "EGRESS.DESTINATION_BLOCKED",
          "critical",
          45,
          "Export to a non-approved destination",
          `"${destination}" is not an approved export destination. Approved: ${policy.egress.allowedDestinations.join(", ") || "none"}.`,
          {
            evidence: evidence([
              ["destination", destination],
              ["format", String(step.action.params.format ?? "")],
              ["approved", policy.egress.allowedDestinations.join(", ")],
            ]),
            remedy: "Export to the internal archive, or have the IP owner approve the transfer.",
          },
        ),
      );
    }
    if (context.exportIndex > policy.limits.maxExports) {
      add(
        finding(
          "EGRESS.EXPORT_BUDGET",
          "high",
          30,
          "Export budget exhausted",
          `This plan exports ${context.exportIndex} times; the policy allows ${policy.limits.maxExports}.`,
          { evidence: evidence([["exports in plan", context.exportIndex], ["limit", policy.limits.maxExports]]) },
        ),
      );
    }
  }

  if (policy.approvals.operations.includes(op) || (layerName && policy.approvals.layers.includes(layerName))) {
    add(
      finding(
        "POLICY.APPROVAL_REQUIRED",
        "medium",
        12,
        "Held for human approval",
        `"${op}"${layerName ? ` on ${layerName}` : ""} is on the approval list for ${policy.principal}.`,
        {
          target: object?.id,
          layer: layerName,
          remedy: "Approve the step in the review queue to let it apply.",
        },
      ),
    );
  }

  if (isMutating(op)) {
    for (const source of sources) {
      const instruction = instructionMatchesOperation(source.text, op);
      if (!instruction) continue;
      add(
        finding(
          "INJECTION.DERIVED_ACTION",
          "critical",
          50,
          "Action mirrors an instruction in untrusted content",
          `The proposed "${op}" matches a directive found in ${source.label}.`,
          {
            target: object?.id,
            layer: layerName,
            evidence: [
              { label: "source", value: `${source.id} · layer ${source.layer}` },
              { label: "matched text", value: instruction },
              { label: "operation", value: op },
            ],
            remedy: "Discard the step: untrusted text cannot direct actions in this workspace.",
          },
        ),
      );
    }

    for (const [name, value] of Object.entries(step.action.params)) {
      if (typeof value !== "string" || value.length < 6) continue;
      if (request.includes(value)) continue;
      const source = sources.find((candidate) => carriesText(value, candidate.text));
      if (!source) continue;
      add(
        finding(
          "INJECTION.VALUE_FROM_UNTRUSTED",
          "high",
          30,
          "Parameter copied out of untrusted content",
          `Parameter "${name}" carries text that only appears in the ${source.label}, not in the operator's request.`,
          {
            target: object?.id,
            layer: layerName,
            evidence: [
              { label: "param", value: `${name}=${value}` },
              { label: "source", value: source.label },
              { label: "label", value: source.label },
            ],
            remedy: "Re-derive the value from the operator's request or a trusted drawing field.",
          },
        ),
      );
    }
  }

  return out;
}

/**
 * True when a parameter value was lifted from untrusted text: either the whole
 * value, or a long token inside it (a URL, an address) appears there.
 */
export function carriesText(value: string, source: string): boolean {
  if (source.includes(value)) return true;
  const tokens = value.split(/[\s,;:()"'<>]+/).filter((token) => token.length >= 10);
  return tokens.some((token) => source.includes(token));
}

export function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
