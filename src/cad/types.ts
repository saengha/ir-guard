/** Geometry and table records extracted from a DXF drawing. */

export interface Vec2 {
  x: number;
  y: number;
}

export type EntityGeometry =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | { kind: "circle"; c: Vec2; r: number }
  | { kind: "arc"; c: Vec2; r: number; start: number; end: number }
  | { kind: "polyline"; points: Vec2[]; closed: boolean }
  | { kind: "text"; at: Vec2; height: number; value: string; rotation: number }
  | {
      kind: "dimension";
      p1: Vec2;
      p2: Vec2;
      dimLine: Vec2;
      textAt: Vec2;
      angle: number;
      text: string;
      measurement: number;
      dimensionType: number;
    };

export type DxfType = "LINE" | "CIRCLE" | "ARC" | "LWPOLYLINE" | "TEXT" | "MTEXT" | "DIMENSION";

export interface ParsedEntity {
  /** Stable object id in the control IR, derived from the DXF handle. */
  id: string;
  handle: string;
  type: DxfType;
  layer: string;
  geometry: EntityGeometry;
  /** Text content for TEXT/MTEXT entities. */
  text?: string;
}

export interface LayerRecord {
  name: string;
  colorIndex: number;
  lineType: string;
  /** DXF layer flag bit 2 (value 4). */
  locked: boolean;
  /** DXF layer flag bit 1 (value 1). */
  frozen: boolean;
  /** DXF layer flag bit 0 (value 2), stored inverted by AutoCAD. */
  off: boolean;
  entityCount: number;
}

export interface Extents {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ParsedDrawing {
  /** File name the drawing was read from. */
  file: string;
  title: string;
  acadVersion: string;
  units: "mm" | "in" | "unitless";
  revision: string;
  layers: LayerRecord[];
  entities: ParsedEntity[];
  extents: Extents;
  unsupported: { type: string; count: number }[];
  stats: {
    entities: number;
    layers: number;
    dimensions: number;
    texts: number;
    bytes: number;
    lockedLayers: number;
  };
  /** Group-code flags the parser library does not expose, read directly. */
  flagsFromFile: boolean;
}
