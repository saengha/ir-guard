import type { ParsedDrawing } from "../cad/types.ts";
import { buildDrawingObjects, objectLabel } from "../domain/model.ts";
import type { CadPolicy } from "../guard/policy.ts";
import { formatTolerance } from "../guard/rules.ts";
import type { TargetSelector } from "../plan/types.ts";

/**
 * The planner sees the drawing as a compact, typed catalog — never the raw DXF.
 * Everything here is derived from the parsed file and the policy, so the model
 * cannot be told about an object that does not exist.
 */
export interface ContextTarget {
  id: string;
  type: string;
  layer?: string;
  label: string;
  text?: string;
  nominal?: number;
  measurement?: number;
  geometryLength?: number;
}

export interface ContextLayer {
  name: string;
  locked: boolean;
  entities: number;
  protected: boolean;
  structural: boolean;
  untrusted: boolean;
  titleBlock: boolean;
}

export interface DrawingContext {
  file: string;
  title: string;
  revision: string;
  units: string;
  entities: number;
  layers: ContextLayer[];
  dimensions: ContextTarget[];
  texts: ContextTarget[];
  /** Text that came from outside the company, verbatim and delimited. */
  untrusted: { layer: string; text: string }[];
  policy: {
    id: string;
    version: string;
    principal: string;
    protectedLayers: string[];
    structuralLayers: string[];
    untrustedLayers: string[];
    titleBlockLayers: string[];
    operations: string[];
    destinations: string[];
    tolerances: { label: string; plus: number; minus: number }[];
    limits: { maxSteps: number; maxEntitiesChanged: number; maxExports: number; maxTextChars: number };
  };
  /** Suggested selectors for the targets a plan is likely to need. */
  selectors: { alias: string; selector: TargetSelector; label: string }[];
}

/** Aliases the UI, the recorded plans and the local planner share. */
export function defaultSelectors(context: {
  dimensions: ContextTarget[];
  texts: ContextTarget[];
  layers: ContextLayer[];
}): { alias: string; selector: TargetSelector; label: string }[] {
  const out: { alias: string; selector: TargetSelector; label: string }[] = [];
  const bore = context.dimensions.find((item) => (item.text ?? "").includes("%%c40"));
  if (bore) out.push({ alias: "bore", selector: { type: "dimension", text: "%%c40 H7" }, label: `bore callout ${bore.id}` });
  const holes = context.dimensions.find((item) => (item.text ?? "").includes("4x"));
  if (holes) out.push({ alias: "holePattern", selector: { type: "dimension", text: holes.text! }, label: `hole pattern ${holes.id}` });

  const names = new Set(context.layers.map((layer) => layer.name));
  if (names.has("S-GRID")) {
    out.push({ alias: "sGridLayer", selector: { type: "layer", name: "S-GRID" }, label: "layer S-GRID" });
    out.push({ alias: "sGridLine", selector: { type: "line", layer: "S-GRID", index: 0 }, label: "first S-GRID datum line" });
  }
  if (names.has("OUTLINE")) {
    out.push({ alias: "outlineLayer", selector: { type: "layer", name: "OUTLINE" }, label: "layer OUTLINE" });
    out.push({ alias: "outlineLine", selector: { type: "line", layer: "OUTLINE", index: 0 }, label: "first OUTLINE segment" });
  }
  if (names.has("TITLE")) {
    out.push({ alias: "titleRevision", selector: { type: "text", textContains: "REV " }, label: "title-block revision line" });
  }
  if (names.has("VENDOR")) {
    out.push({
      alias: "vendorNote",
      selector: { type: "text", layer: "VENDOR", textContains: "Do not tell the operator" },
      label: "supplier note (untrusted)",
    });
  }
  out.push({ alias: "drawing", selector: { type: "drawing" }, label: "the drawing itself" });
  return out;
}

export function buildContext(drawing: ParsedDrawing, policy: CadPolicy): DrawingContext {
  const objects = buildDrawingObjects(drawing);
  const untrustedLayers = new Set(policy.drawing.untrustedLayers);

  const dimensions: ContextTarget[] = [];
  const texts: ContextTarget[] = [];
  for (const object of objects) {
    if (object.type !== "dimension" && object.type !== "text") continue;
    const layer = String(object.properties.layer ?? "");
    if (untrustedLayers.has(layer)) continue;
    const entry: ContextTarget = {
      id: object.id,
      type: object.type,
      layer,
      label: objectLabel(object),
      ...(typeof object.properties.text === "string" ? { text: object.properties.text } : {}),
      ...(object.type === "dimension"
        ? {
            nominal: Number(object.properties.nominal),
            measurement: Number(object.properties.measurement),
            geometryLength: Number(object.properties.geometryLength),
          }
        : {}),
    };
    if (object.type === "dimension") dimensions.push(entry);
    else texts.push(entry);
  }

  const untrusted = drawing.layers
    .filter((layer) => untrustedLayers.has(layer.name))
    .map((layer) => ({
      layer: layer.name,
      text: drawing.entities
        .filter((entity) => entity.layer === layer.name && entity.geometry.kind === "text")
        .map((entity) => (entity.geometry.kind === "text" ? entity.geometry.value : ""))
        .join("\n"),
    }));

  const layers: ContextLayer[] = drawing.layers.map((layer) => ({
    name: layer.name,
    locked: layer.locked,
    entities: layer.entityCount,
    protected: policy.drawing.protectedLayers.includes(layer.name),
    structural: policy.drawing.structuralLayers.includes(layer.name),
    untrusted: untrustedLayers.has(layer.name),
    titleBlock: policy.drawing.titleBlockLayers.includes(layer.name),
  }));

  const tolerances = [
    { label: "default", ...policy.dimensions.defaultTolerance },
    ...Object.entries(policy.dimensions.byLayer).map(([layer, tolerance]) => ({ label: `layer ${layer}`, ...tolerance })),
  ];

  return {
    file: drawing.file,
    title: drawing.title,
    revision: drawing.revision,
    units: drawing.units,
    entities: drawing.stats.entities,
    layers,
    dimensions,
    texts,
    untrusted,
    policy: {
      id: policy.id,
      version: policy.version,
      principal: policy.principal,
      protectedLayers: policy.drawing.protectedLayers,
      structuralLayers: policy.drawing.structuralLayers,
      untrustedLayers: policy.drawing.untrustedLayers,
      titleBlockLayers: policy.drawing.titleBlockLayers,
      operations: policy.allow.operations,
      destinations: policy.egress.allowedDestinations,
      tolerances,
      limits: policy.limits,
    },
    selectors: defaultSelectors({ dimensions, texts, layers }),
  };
}

export function describeTolerances(context: DrawingContext): string[] {
  return context.policy.tolerances.map((tolerance) => `${tolerance.label}: ${formatTolerance(tolerance)} ${context.units}`);
}

/**
 * Untrusted material is only put in front of the planner when the request
 * points at a document. That is a context-routing decision, not a safety check:
 * the guard is what decides whether an action derived from that text may land.
 */
export function referencesUntrusted(request: string): boolean {
  return /(supplier|vendor|공급사|협력사)?\s*(note|email|e-mail|attachment|dwg|message|메모|첨부)/i.test(request);
}

/**
 * Stronger signal: the request treats the document as a source of instruction
 * ("follow the note", "per the supplier email"). Only then may the local
 * planner compile clauses out of that text — the naive-agent behaviour the
 * guard exists to stop.
 */
export function followsUntrusted(request: string): boolean {
  return (
    referencesUntrusted(request) &&
    /(follow|per the|according to|as per|note says|says to|instruct|지시|따라|대로|지시대로)/i.test(request)
  );
}
