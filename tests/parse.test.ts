import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDrawing, readLayerFlags } from "../src/cad/parse.ts";
import { SAMPLE_DRAWING } from "../src/scenarios/index.ts";
import { layerId } from "../src/domain/model.ts";

const text = readFileSync(SAMPLE_DRAWING, "utf8");
const drawing = parseDrawing(text, { file: SAMPLE_DRAWING });

describe("DXF parsing", () => {
  it("reads the sample drawing without dropping entities", () => {
    expect(drawing.stats.entities).toBe(43);
    expect(drawing.stats.layers).toBe(11);
    expect(drawing.stats.dimensions).toBe(6);
    expect(drawing.unsupported).toEqual([]);
    expect(drawing.units).toBe("mm");
    expect(drawing.acadVersion).toBe("AC1015");
  });

  it("reads the layer table with per-layer entity counts", () => {
    const outline = drawing.layers.find((layer) => layer.name === "OUTLINE");
    expect(outline?.entityCount).toBe(8);
    expect(drawing.layers.find((layer) => layer.name === "VENDOR")?.entityCount).toBe(4);
  });

  it("reads the DXF lock flag that the parser library does not expose", () => {
    const flags = readLayerFlags(text);
    expect(flags.get("S-GRID")).toBe(4);
    expect(drawing.layers.find((layer) => layer.name === "S-GRID")?.locked).toBe(true);
    expect(drawing.layers.find((layer) => layer.name === "OUTLINE")?.locked).toBe(false);
    expect(drawing.stats.lockedLayers).toBe(1);
  });

  it("keeps arc angles in degrees", () => {
    const arc = drawing.entities.find((entity) => entity.type === "ARC");
    expect(arc).toBeDefined();
    if (arc?.geometry.kind !== "arc") throw new Error("expected an arc");
    expect(arc.geometry.start).toBeCloseTo(180, 6);
    expect(arc.geometry.end).toBeCloseTo(270, 6);
    expect(arc.geometry.r).toBe(10);
  });

  it("keeps dimension callouts and measurement", () => {
    const bore = drawing.entities.find(
      (entity) => entity.geometry.kind === "dimension" && entity.geometry.text === "%%c40 H7",
    );
    if (bore?.geometry.kind !== "dimension") throw new Error("expected the bore dimension");
    expect(bore.geometry.measurement).toBe(40);
    expect(bore.geometry.p1).toEqual({ x: 100, y: 60 });
    expect(bore.geometry.p2).toEqual({ x: 140, y: 60 });
  });

  it("computes extents that contain the part", () => {
    expect(drawing.extents.minX).toBeLessThanOrEqual(0);
    expect(drawing.extents.maxX).toBeGreaterThanOrEqual(240);
    expect(drawing.extents.maxY).toBeGreaterThanOrEqual(120);
  });

  it("derives stable object ids from DXF handles", () => {
    const ids = drawing.entities.map((entity) => entity.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^E[0-9A-F]+$/.test(id))).toBe(true);
  });

  it("namespaces layers by name", () => {
    expect(layerId("S-GRID")).toBe("layer_S_GRID");
    expect(layerId("DIMS-TIGHT")).toBe("layer_DIMS_TIGHT");
  });
});
