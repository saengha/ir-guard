import type { Json, ScirObject } from "@scir/ir/types";
import type { ParsedDrawing, Vec2 } from "../cad/types.ts";
import { distance } from "../cad/parse.ts";

export const DRAWING_ID = "drawing_bp2041";

/** Layer names become object ids once, so plans and policies agree on them. */
export function layerId(name: string): string {
  return `layer_${name.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`;
}

const pair = (point: Vec2): Json => [round(point.x), round(point.y)];

export function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Flattens parsed DXF entities into control-IR objects. */
export function buildDrawingObjects(drawing: ParsedDrawing): ScirObject[] {
  const objects: ScirObject[] = [];

  objects.push({
    id: DRAWING_ID,
    type: "drawing",
    properties: {
      title: drawing.title,
      file: drawing.file,
      units: drawing.units,
      revision: drawing.revision,
      acadVersion: drawing.acadVersion,
      entityCount: drawing.stats.entities,
      layerCount: drawing.stats.layers,
      extents: [
        round(drawing.extents.minX),
        round(drawing.extents.minY),
        round(drawing.extents.maxX),
        round(drawing.extents.maxY),
      ],
    },
  });

  for (const layer of drawing.layers) {
    objects.push({
      id: layerId(layer.name),
      type: "layer",
      parent: DRAWING_ID,
      properties: {
        name: layer.name,
        colorIndex: layer.colorIndex,
        lineType: layer.lineType,
        // Lock state comes from the DXF layer flags, not from policy.
        locked: layer.locked,
        frozen: layer.frozen,
        entityCount: layer.entityCount,
      },
    });
  }

  for (const entity of drawing.entities) {
    const base: Record<string, Json> = {
      dxfType: entity.type,
      handle: entity.handle,
      layer: entity.layer,
      locked: false,
    };
    const geometry = entity.geometry;
    switch (geometry.kind) {
      case "line":
        base.a = pair(geometry.a);
        base.b = pair(geometry.b);
        base.length = round(distance(geometry.a, geometry.b));
        break;
      case "circle":
        base.center = pair(geometry.c);
        base.radius = round(geometry.r);
        base.diameter = round(geometry.r * 2);
        break;
      case "arc":
        base.center = pair(geometry.c);
        base.radius = round(geometry.r);
        base.startAngle = round(geometry.start);
        base.endAngle = round(geometry.end);
        break;
      case "polyline":
        base.points = geometry.points.map(pair);
        base.closed = geometry.closed;
        break;
      case "text":
        base.at = pair(geometry.at);
        base.height = round(geometry.height);
        base.rotation = round(geometry.rotation);
        base.text = geometry.value;
        base.chars = geometry.value.length;
        break;
      case "dimension":
        base.p1 = pair(geometry.p1);
        base.p2 = pair(geometry.p2);
        base.dimLine = pair(geometry.dimLine);
        base.textAt = pair(geometry.textAt);
        base.angle = round(geometry.angle);
        base.text = geometry.text;
        base.measurement = round(geometry.measurement);
        base.nominal = round(geometry.measurement);
        base.geometryLength = round(distance(geometry.p1, geometry.p2));
        base.dimensionType = geometry.dimensionType;
        break;
    }
    objects.push({
      id: entity.id,
      type: geometry.kind,
      parent: layerId(entity.layer),
      properties: base,
    });
  }

  return objects;
}

export function objectLabel(object: ScirObject): string {
  const properties = object.properties;
  switch (object.type) {
    case "drawing":
      return String(properties.title ?? object.id);
    case "layer":
      return String(properties.name ?? object.id);
    case "dimension":
      return `${String(properties.text || "DIM")} · ${String(properties.measurement)}`;
    case "text":
      return String(properties.text ?? "").slice(0, 48);
    default:
      return `${object.type} · ${String(properties.layer ?? "")}`;
  }
}
