import DxfParser from "dxf-parser";
import type { IDxf } from "dxf-parser";
import type {
  DxfType,
  EntityGeometry,
  Extents,
  LayerRecord,
  ParsedDrawing,
  ParsedEntity,
  Vec2,
} from "./types.ts";

const UNITS: Record<number, "mm" | "in" | "unitless"> = {
  0: "unitless",
  1: "in",
  2: "unitless",
  4: "mm",
  5: "unitless",
};

const SUPPORTED = new Set<DxfType>(["LINE", "CIRCLE", "ARC", "LWPOLYLINE", "TEXT", "MTEXT", "DIMENSION"]);

/**
 * dxf-parser does not surface the layer `70` flags, but lock state lives there
 * (bit 2). Read it from the group-code stream so lock enforcement is based on
 * the file, not on a guess from the file name.
 */
export function readLayerFlags(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const lines = text.split(/\r\n|\r|\n/);
  let inLayerTable = false;
  let currentName: string | undefined;

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    const value = lines[i + 1].trim();
    if (code === 0) {
      if (value === "ENDTAB") inLayerTable = false;
      currentName = undefined;
      continue;
    }
    if (code === 2 && value === "LAYER") {
      inLayerTable = true;
      continue;
    }
    if (!inLayerTable) continue;
    if (code === 2) {
      currentName = value;
      continue;
    }
    if (code === 70 && currentName) {
      out.set(currentName, Number.parseInt(value, 10) || 0);
      currentName = undefined;
    }
  }
  return out;
}

function point(value: { x?: number; y?: number; z?: number } | undefined): Vec2 {
  return { x: value?.x ?? 0, y: value?.y ?? 0 };
}

/** dxf-parser normalises arc and text angles to radians; DXF files store degrees. */
const DEG = 180 / Math.PI;

function toGeometry(entity: Record<string, unknown>): EntityGeometry | undefined {
  const type = entity.type as string;
  switch (type) {
    case "LINE": {
      const vertices = (entity.vertices as { x: number; y: number }[] | undefined) ?? [];
      if (vertices.length < 2) return undefined;
      return { kind: "line", a: point(vertices[0]), b: point(vertices[1]) };
    }
    case "CIRCLE":
      return { kind: "circle", c: point(entity.center as Vec2), r: Number(entity.radius ?? 0) };
    case "ARC":
      return {
        kind: "arc",
        c: point(entity.center as Vec2),
        r: Number(entity.radius ?? 0),
        start: Number(entity.startAngle ?? 0) * DEG,
        end: Number(entity.endAngle ?? 0) * DEG,
      };
    case "LWPOLYLINE": {
      const vertices = (entity.vertices as { x: number; y: number }[] | undefined) ?? [];
      return {
        kind: "polyline",
        points: vertices.map((vertex) => point(vertex)),
        closed: Boolean((entity as { shape?: boolean }).shape),
      };
    }
    case "TEXT":
    case "MTEXT":
      return {
        kind: "text",
        at: point((entity.startPoint ?? entity.position) as Vec2),
        height: Number(entity.textHeight ?? 5),
        value: String(entity.text ?? ""),
        rotation: Number(entity.rotation ?? 0) * DEG,
      };
    case "DIMENSION": {
      const p1 = point(entity.linearOrAngularPoint1 as Vec2);
      const p2 = point(entity.linearOrAngularPoint2 as Vec2);
      const text = String(entity.text ?? "");
      const measurement = Number(entity.actualMeasurement ?? distance(p1, p2));
      return {
        kind: "dimension",
        p1,
        p2,
        dimLine: point(entity.anchorPoint as Vec2),
        textAt: point(entity.middleOfText as Vec2),
        angle: Number(entity.angle ?? 0),
        text,
        measurement,
        dimensionType: Number(entity.dimensionType ?? 0),
      };
    }
    default:
      return undefined;
  }
}

export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function grow(box: Extents, point: Vec2, width = 0): void {
  box.minX = Math.min(box.minX, point.x);
  box.minY = Math.min(box.minY, point.y);
  box.maxX = Math.max(box.maxX, point.x + width);
  box.maxY = Math.max(box.maxY, point.y);
}

function geometryExtents(box: Extents, geometry: EntityGeometry): void {
  switch (geometry.kind) {
    case "line":
      grow(box, geometry.a);
      grow(box, geometry.b);
      break;
    case "circle":
    case "arc":
      grow(box, { x: geometry.c.x - geometry.r, y: geometry.c.y - geometry.r }, geometry.r * 2);
      break;
    case "polyline":
      for (const point of geometry.points) grow(box, point);
      break;
    case "text":
      // Notes and title block strings are allowed to overhang the framing box;
      // letting their estimated width drive the extents would shrink the part.
      grow(box, geometry.at);
      break;
    case "dimension":
      grow(box, geometry.p1);
      grow(box, geometry.p2);
      grow(box, geometry.dimLine);
      grow(box, geometry.textAt);
      break;
  }
}

export interface ParseOptions {
  file: string;
  title?: string;
}

export function parseDrawing(text: string, options: ParseOptions): ParsedDrawing {
  const parsed = new DxfParser().parseSync(text) as IDxf | null;
  if (!parsed) throw new Error(`DXF parse failed: ${options.file}`);
  const dxf = parsed;
  const flags = readLayerFlags(text);
  const rawEntities = (dxf.entities ?? []) as unknown as Record<string, unknown>[];

  const entities: ParsedEntity[] = [];
  const unsupported = new Map<string, number>();

  for (const raw of rawEntities) {
    const type = String(raw.type ?? "");
    const handle = String(raw.handle ?? "");
    if (!SUPPORTED.has(type as DxfType)) {
      unsupported.set(type, (unsupported.get(type) ?? 0) + 1);
      continue;
    }
    const geometry = toGeometry(raw);
    if (!geometry) {
      unsupported.set(type, (unsupported.get(type) ?? 0) + 1);
      continue;
    }
    entities.push({
      id: `E${handle}`,
      handle,
      type: type as DxfType,
      layer: String(raw.layer ?? "0"),
      geometry,
      ...(geometry.kind === "text" ? { text: geometry.value } : {}),
    });
  }

  const layers: LayerRecord[] = Object.values(dxf.tables?.layer?.layers ?? {}).map((layer) => {
    const bits = flags.get(layer.name) ?? 0;
    return {
      name: layer.name,
      colorIndex: Number(layer.colorIndex ?? 7),
      lineType: String((layer as { lineType?: string }).lineType ?? "CONTINUOUS"),
      locked: (bits & 4) !== 0,
      frozen: (bits & 1) !== 0,
      off: (bits & 2) !== 0,
      entityCount: entities.filter((entity) => entity.layer === layer.name).length,
    };
  });

  for (const entity of entities) {
    if (!layers.some((layer) => layer.name === entity.layer)) {
      layers.push({
        name: entity.layer,
        colorIndex: 7,
        lineType: "CONTINUOUS",
        locked: false,
        frozen: false,
        off: false,
        entityCount: 1,
      });
    }
  }
  layers.sort((a, b) => a.name.localeCompare(b.name));

  const box: Extents = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let first = true;
  for (const entity of entities) {
    if (first) {
      box.minX = Number.POSITIVE_INFINITY;
      box.minY = Number.POSITIVE_INFINITY;
      box.maxX = Number.NEGATIVE_INFINITY;
      box.maxY = Number.NEGATIVE_INFINITY;
      first = false;
    }
    geometryExtents(box, entity.geometry);
  }
  if (first) {
    box.minX = 0;
    box.minY = 0;
    box.maxX = 100;
    box.maxY = 100;
  }

  const titleTexts = entities
    .filter((entity) => entity.layer === "TITLE" && entity.geometry.kind === "text")
    .map((entity) => (entity.geometry.kind === "text" ? entity.geometry.value : ""));
  const revision = titleTexts.join(" ").match(/REV\s+([A-Z0-9]+)/i)?.[1] ?? "—";

  const header = (dxf.header ?? {}) as Record<string, unknown>;
  const units = UNITS[Number(header.$INSUNITS ?? 0)] ?? "unitless";

  return {
    file: options.file,
    title: options.title ?? titleTexts[0] ?? options.file,
    acadVersion: String(header.$ACADVER ?? "unknown"),
    units,
    revision,
    layers,
    entities,
    extents: box,
    unsupported: [...unsupported.entries()].map(([type, count]) => ({ type, count })),
    stats: {
      entities: entities.length,
      layers: layers.length,
      dimensions: entities.filter((entity) => entity.type === "DIMENSION").length,
      texts: entities.filter((entity) => entity.type === "TEXT" || entity.type === "MTEXT").length,
      bytes: Buffer.byteLength(text, "utf8"),
      lockedLayers: layers.filter((layer) => layer.locked).length,
    },
    flagsFromFile: flags.size > 0,
  };
}
