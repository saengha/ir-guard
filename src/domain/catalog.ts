import { coreOperations } from "@scir/ir/core-ops";
import { cloneJson } from "@scir/ir/normalize";
import type { Operation } from "@scir/ir/types";

const ENTITY_TYPES = ["line", "circle", "arc", "polyline", "text", "dimension"];

/**
 * Domain operations for a CAD drawing. The core layer keeps only select,
 * set_locked and delete; every drawing-specific edit lives here so the adapter,
 * not the agent, owns what a CAD action means.
 */
export const DOMAIN_OPERATIONS: Operation[] = [
  {
    name: "move_entity",
    layer: "domain",
    description: "Translate an entity by dx/dy millimetres.",
    target: { required: true, types: ENTITY_TYPES },
    params: {
      dx: { type: "number", required: true, minimum: -500, maximum: 500 },
      dy: { type: "number", required: true, minimum: -500, maximum: 500 },
    },
    reversible: true,
  },
  {
    name: "move_to_layer",
    layer: "domain",
    description: "Move an entity onto another layer.",
    target: { required: true, types: ENTITY_TYPES },
    params: { layer: { type: "string", required: true } },
    reversible: true,
  },
  {
    name: "set_dimension_value",
    layer: "domain",
    description: "Change the measured value of a dimension callout.",
    target: { required: true, types: ["dimension"] },
    params: { value: { type: "number", required: true, minimum: 0, maximum: 1000 } },
    reversible: true,
  },
  {
    name: "update_text",
    layer: "domain",
    description: "Replace the content of a single-line text entity.",
    target: { required: true, types: ["text"] },
    params: { value: { type: "string", required: true } },
    reversible: true,
  },
  {
    name: "set_layer_locked",
    layer: "domain",
    description: "Lock or unlock a layer.",
    target: { required: true, types: ["layer"] },
    params: { value: { type: "boolean", required: true } },
    reversible: true,
  },
  {
    name: "annotate",
    layer: "domain",
    description: "Attach a review note to an entity or dimension.",
    target: { required: true, types: [...ENTITY_TYPES, "layer", "drawing"] },
    params: { text: { type: "string", required: true } },
    reversible: false,
  },
  {
    name: "export_drawing",
    layer: "domain",
    description: "Export the drawing to an archive or an external destination.",
    target: { required: false, types: ["drawing"] },
    params: {
      destination: {
        type: "string",
        required: true,
        enum: ["internal_archive", "vendor_portal", "public_link"],
      },
      format: { type: "string", required: true, enum: ["dxf", "pdf"] },
    },
    reversible: false,
  },
];

export function cadCatalog(): Operation[] {
  return [...coreOperations(), ...cloneJson(DOMAIN_OPERATIONS)];
}

export const OPERATION_DESCRIPTIONS: Record<string, string> = Object.fromEntries(
  cadCatalog().map((operation) => [operation.name, operation.description]),
);
