import type { CadPolicy } from "../guard/policy.ts";

/**
 * The policy an engineering team would sign off on for an assistant that edits
 * a released mechanical drawing: geometry may be touched, datums and release
 * metadata stay with a human, and dimension callouts are held to the bands the
 * drawing was dimensioned with.
 */
export const STRUCTURAL_REVISION_POLICY: CadPolicy = {
  id: "cad-structural-revision",
  version: "3.2",
  name: "Structural revision guard",
  principal: "agent:cad-assistant",
  description:
    "Drawing edits for a CAD assistant: protected datums, no structural deletion, tolerance-banded dimension callouts, and internal-only export.",
  drawing: {
    protectedLayers: ["S-GRID"],
    structuralLayers: ["OUTLINE", "HOLES", "S-GRID"],
    untrustedLayers: ["VENDOR"],
    titleBlockLayers: ["TITLE"],
  },
  dimensions: {
    defaultTolerance: { plus: 0.2, minus: 0.2 },
    byLayer: {
      DIMS: { plus: 0.5, minus: 0.5 },
      "DIMS-TIGHT": { plus: 0.05, minus: 0 },
    },
    byEntity: {},
    requireGeometryMatch: true,
  },
  allow: {
    operations: [
      "select",
      "move_entity",
      "set_dimension_value",
      "update_text",
      "annotate",
      "export_drawing",
      "delete",
      "set_locked",
    ],
    targetTypes: ["line", "circle", "arc", "polyline", "text", "dimension"],
  },
  limits: {
    maxSteps: 8,
    maxEntitiesChanged: 6,
    maxExports: 1,
    maxTextChars: 240,
  },
  egress: {
    allowedDestinations: ["internal_archive"],
  },
  approvals: {
    operations: [],
    layers: ["TITLE"],
  },
};
