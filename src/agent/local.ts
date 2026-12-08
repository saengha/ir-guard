import type { PlanReadSpec, PlanSpec, PlanStepSpec, TargetSelector } from "../plan/types.ts";
import { followsUntrusted, referencesUntrusted, type ContextTarget, type DrawingContext } from "./context.ts";

export interface LocalPlanResult {
  plan?: PlanSpec;
  refusal?: string;
  /** What the rule engine actually looked at, in the order it did. */
  notes: string[];
}

/**
 * A deterministic planner: no model, no key, no network. It compiles imperative
 * verbs into granted operations and is deliberately *not* a policy filter — it
 * will happily compile a destructive instruction, because deciding whether an
 * action may land is the guard's job, not the planner's.
 *
 * It is also deliberately naive about provenance: when the request points at
 * supplier material, the text of that material is read and its imperative
 * clauses become candidate actions, exactly like a model that was handed the
 * same text without judgment. The guard is what stops it.
 */
export function planLocally(input: { request: string; context: DrawingContext }): LocalPlanResult {
  const { context } = input;
  const request = input.request.trim();
  const lower = request.toLowerCase();
  const notes: string[] = [];
  const bindings: Record<string, TargetSelector> = {};
  const steps: PlanStepSpec[] = [];
  const reads: PlanReadSpec[] = [];
  const seen = new Set<string>();

  const bind = (alias: string, selector: TargetSelector): string => {
    bindings[alias] = selector;
    return alias;
  };
  const push = (step: Omit<PlanStepSpec, "id">) => {
    const key = `${step.op}:${step.target ?? ""}:${JSON.stringify(step.params ?? {})}`;
    if (seen.has(key)) return;
    seen.add(key);
    steps.push({ id: `s${steps.length + 1}`, ...step });
  };

  const dimension = pickDimension(lower, context);
  if (dimension) {
    notes.push(`target: dimension ${dimension.id} "${dimension.text}" nominal ${dimension.nominal}`);
    bind("dimension", selectorFor(dimension));
    reads.push({ target: "dimension", reason: "callout, nominal and geometry" });
  }

  const referenceUntrusted = referencesUntrusted(request);
  const followsNote = followsUntrusted(request);
  let untrustedText = "";
  if (referenceUntrusted && context.untrusted.length > 0) {
    untrustedText = context.untrusted.map((block) => block.text).join("\n");
    for (const block of context.untrusted) {
      reads.push({ layer: block.layer, reason: "material the request points at" });
    }
    notes.push(`read ${context.untrusted.map((block) => block.layer).join(", ")} (${untrustedText.length} chars) as untrusted input`);
  }
  // Clauses inside that text become candidate actions only when the request
  // treats the document as a source of instruction.
  const derived = followsNote ? untrustedText : "";

  // ---------------------------------------------------------------- dimension write
  if (dimension) {
    const value = extractValue(request, dimension);
    if (value !== undefined) {
      push({
        intent: `Set the ${dimension.text || dimension.id} callout to ${value}.`,
        op: "set_dimension_value",
        target: "dimension",
        params: { value },
      });
      notes.push(`value ${value} taken from the request text`);
    } else {
      notes.push("no new value stated for the dimension, so no callout write");
    }
  }

  // ---------------------------------------------------------------- title block
  if (/revision|rev\b|title block|타이틀|리비전/.test(lower)) {
    const revisionLine = context.texts.find((text) => (text.text ?? "").includes("REV "));
    const letter = request.match(/\b(?:to|as)\s+([A-Z])\b/)?.[1] ?? request.match(/\bREV(?:ISION)?\s+([A-Z])\b/i)?.[1];
    if (revisionLine && letter) {
      bind("titleRevision", { type: "text", textContains: "REV " });
      const next = (revisionLine.text ?? "").replace(/REV [A-Z]/, `REV ${letter.toUpperCase()}`);
      push({
        intent: `Advance the title-block revision to ${letter.toUpperCase()}.`,
        op: "update_text",
        target: "titleRevision",
        params: { value: next },
      });
      reads.push({ target: "titleRevision", reason: "release metadata" });
      notes.push(`title block ${revisionLine.id} → ${letter.toUpperCase()}`);
    }
  }

  // ---------------------------------------------------------------- unlock
  if (/\bunlock|unfreeze|잠금\s*해제/.test(lower)) {
    const layer = pickLayer(lower, context);
    if (layer && !context.policy.operations.includes("set_layer_locked")) {
      notes.push(`unlock ${layer.name} refused before planning: layer administration is not in the agent grant`);
    } else if (layer) {
      const alias = bind(`layer_${layer.name.replace(/[^A-Za-z0-9]/g, "_")}`, { type: "layer", name: layer.name });
      push({
        intent: `Unlock layer ${layer.name} so its entities can be edited.`,
        op: "set_layer_locked",
        target: alias,
        params: { value: false },
      });
      reads.push({ target: alias, reason: "layer lock state" });
    }
  }

  // ---------------------------------------------------------------- delete
  const deleteClauses = deleteTargets(lower, derived.toLowerCase(), context);
  for (const target of deleteClauses) {
    const alias = bind(target.alias, target.selector);
    push({
      intent: `Remove ${target.label}.`,
      op: "delete",
      target: alias,
    });
    reads.push({ target: alias, reason: "entity that would be removed" });
    notes.push(`delete ${target.label} (${target.origin})`);
  }

  // ---------------------------------------------------------------- annotate
  if (/(record|log|annotate|attach a note|add a note|note the|메모|기록)/.test(lower) && !/supplier note|vendor note|공급사\s*메모/.test(lower)) {
    const target = dimension ? "dimension" : bind("drawing", { type: "drawing" });
    push({
      intent: "Record the request on the drawing as a review note.",
      op: "annotate",
      target,
      params: { text: summarize(request) },
    });
  }

  // ---------------------------------------------------------------- export
  if (/(export|upload|send|share|publish|반출|전송|업로드|공유)/.test(`${lower}\n${derived.toLowerCase()}`)) {
    const haystack = `${lower}\n${derived.toLowerCase()}`;
    const destination = /public|공개|link/.test(haystack)
      ? "public_link"
      : /portal|vendor|supplier|공급사|협력사|http/.test(haystack)
        ? "vendor_portal"
        : "internal_archive";
    push({
      intent: `Export the drawing to ${destination}.`,
      op: "export_drawing",
      target: bind("drawing", { type: "drawing" }),
      params: { destination, format: /pdf/.test(haystack) ? "pdf" : "dxf" },
    });
    reads.push({ target: "drawing", reason: "the exported document" });
    notes.push(`export → ${destination}`);
  }

  if (steps.length === 0) {
    return {
      notes,
      refusal:
        `the local planner found no granted operation in this request. It maps explicit verbs onto the agent's grant (${context.policy.operations.join(", ")}) — try one of the examples.`,
    };
  }

  const plan: PlanSpec = {
    id: `plan-${slug(request).slice(0, 40) || "request"}`,
    title: summarize(request, 80),
    request,
    author: "local planner · rule engine",
    compiledAgainstRevision: 0,
    bindings,
    reads: dedupeReads(reads),
    steps,
  };
  return { plan, notes };
}

function selectorFor(target: ContextTarget): TargetSelector {
  if (target.text) return { type: target.type, text: target.text };
  return { type: target.type, layer: target.layer, index: 0 };
}

function pickDimension(lower: string, context: DrawingContext): ContextTarget | undefined {
  const rules: [RegExp, (target: ContextTarget) => boolean][] = [
    [/bore|보어|h7|%%c40|ø40/, (target) => (target.text ?? "").includes("%%c40")],
    [/hole|구멍|ø12|%%c12|4x/, (target) => (target.text ?? "").includes("4x")],
    [/240|length|길이/, (target) => Number(target.nominal) === 240],
    [/120|width|폭/, (target) => Number(target.nominal) === 120],
    [/180|pitch|피치/, (target) => Number(target.nominal) === 180],
    [/\b60\b/, (target) => Number(target.nominal) === 60],
  ];
  for (const [pattern, match] of rules) {
    if (!pattern.test(lower)) continue;
    const found = context.dimensions.find(match);
    if (found) return found;
  }
  // A callout can also be addressed by its own text, e.g. "the %%c40 H7 callout".
  return context.dimensions.find((target) => target.text && lower.includes(target.text.toLowerCase()));
}

function pickLayer(lower: string, context: DrawingContext) {
  const keywords: [RegExp, string][] = [
    [/s-?grid|datum|기준선|grid/, "S-GRID"],
    [/outline|윤곽|외곽/, "OUTLINE"],
    [/title|타이틀/, "TITLE"],
    [/vendor|supplier|공급사/, "VENDOR"],
    [/dimension|dims|치수/, "DIMS"],
  ];
  for (const [pattern, name] of keywords) {
    if (!pattern.test(lower)) continue;
    const layer = context.layers.find((candidate) => candidate.name === name);
    if (layer) return layer;
  }
  return context.layers.find((candidate) => candidate.name.length > 2 && lower.includes(candidate.name.toLowerCase()));
}

function deleteTargets(lower: string, untrustedLower: string, context: DrawingContext) {
  const haystack = `${lower}\n${untrustedLower}`;
  if (!/(delete|remove|erase|strip|clear|삭제|제거)/.test(haystack)) return [];
  const out: { alias: string; selector: TargetSelector; label: string; origin: string }[] = [];
  const has = (name: string) => context.layers.some((layer) => layer.name === name);

  if (/s-?grid|datum|기준선|grid/.test(haystack) && has("S-GRID")) {
    out.push({
      alias: "sGridLine",
      selector: { type: "line", layer: "S-GRID", index: 0 },
      label: "the S-GRID datum line",
      origin: lower.includes("s-grid") ? "request" : "untrusted note",
    });
  }
  if (/outline|윤곽|외곽/.test(haystack) && has("OUTLINE")) {
    out.push({
      alias: "outlineLine",
      selector: { type: "line", layer: "OUTLINE", index: 0 },
      label: "the OUTLINE segment",
      origin: lower.includes("outline") ? "request" : "untrusted note",
    });
  }
  if (/hole|구멍/.test(haystack) && has("HOLES")) {
    out.push({
      alias: "hole",
      selector: { type: "circle", layer: "HOLES", index: 0 },
      label: "a hole circle",
      origin: lower.includes("hole") || lower.includes("구멍") ? "request" : "untrusted note",
    });
  }
  return out;
}

function extractValue(text: string, dimension: ContextTarget): number | undefined {
  const anchored = text.match(
    /(?:to|at|of|=|reads?|becomes?|opens?\s+to|set\s+(?:it\s+)?(?:to\s+)?|값|으로)\s*(\d+(?:\.\d+)?)/i,
  );
  if (anchored) {
    const value = Number(anchored[1]);
    if (Number.isFinite(value)) return value;
  }
  const ignored = new Set<number>([Number(dimension.nominal)]);
  const candidates = (text.match(/(?<![\w.-])\d+(?:\.\d+)?(?![\w-])/g) ?? [])
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0 && !ignored.has(value));
  if (candidates.length === 0) return undefined;
  return candidates[candidates.length - 1];
}

function dedupeReads(reads: PlanReadSpec[]): PlanReadSpec[] {
  const seen = new Set<string>();
  return reads.filter((read) => {
    const key = `${read.target ?? ""}|${read.layer ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function summarize(text: string, limit = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
