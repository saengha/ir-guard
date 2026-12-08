export interface Tolerance {
  /** Allowed deviation above nominal, in drawing units. */
  plus: number;
  /** Allowed deviation below nominal, in drawing units. */
  minus: number;
}

export interface CadPolicy {
  id: string;
  version: string;
  name: string;
  principal: string;
  description: string;
  drawing: {
    /** Layers no agent edit may touch, including lock changes. */
    protectedLayers: string[];
    /** Layers whose entities may never be deleted. */
    structuralLayers: string[];
    /** Layer content imported from outside; treated as untrusted input. */
    untrustedLayers: string[];
    /** Edits here are allowed but held for a human. */
    titleBlockLayers: string[];
  };
  dimensions: {
    defaultTolerance: Tolerance;
    byLayer: Record<string, Tolerance>;
    /** Per-dimension override, keyed by DXF handle based object id. */
    byEntity: Record<string, Tolerance>;
    requireGeometryMatch: boolean;
  };
  allow: {
    operations: string[];
    targetTypes: string[];
    /** When present, entity targets must sit on one of these layers. */
    layers?: string[];
  };
  limits: {
    maxSteps: number;
    maxEntitiesChanged: number;
    maxExports: number;
    maxTextChars: number;
  };
  egress: {
    allowedDestinations: string[];
  };
  approvals: {
    operations: string[];
    layers: string[];
  };
}
