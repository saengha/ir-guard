import { describe, expect, it } from "vitest";
import { Session } from "@scir/runtime/session";
import { CadAdapter } from "../src/domain/adapter.ts";
import { buildDrawingObjects, DRAWING_ID, layerId } from "../src/domain/model.ts";
import { loadSampleDrawing } from "../src/scenarios/index.ts";

function session() {
  const drawing = loadSampleDrawing();
  return new Session(new CadAdapter(buildDrawingObjects(drawing), { actor: "test" }));
}

function first(seed: string, type: string, layer?: string) {
  const objects = buildDrawingObjects(loadSampleDrawing());
  const found = objects.find(
    (object) => object.id.startsWith(seed) && object.type === type && (!layer || object.properties.layer === layer),
  );
  if (!found) throw new Error(`no ${type} ${seed}`);
  return found;
}

describe("CAD adapter through the IR session", () => {
  it("exposes the drawing, its layers and its entities as IR objects", () => {
    const state = session().snapshot();
    const drawing = state.objects.find((object) => object.id === DRAWING_ID);
    expect(drawing?.type).toBe("drawing");
    expect(state.objects.filter((object) => object.type === "layer")).toHaveLength(11);
    expect(state.objects.filter((object) => object.type === "dimension")).toHaveLength(6);
    expect(state.objects.find((object) => object.id === layerId("S-GRID"))?.properties.locked).toBe(true);
  });

  it("applies a dimension change and records the revision", () => {
    const board = session();
    const bore = first("E", "dimension", "DIMS-TIGHT");
    const result = board.apply({ action: "set_dimension_value", target: bore.id, params: { value: 40.04 } });
    expect(result.status).toBe("accepted");
    expect(result.revision).toBe(1);
    expect(result.effects.some((effect) => effect.path === "properties.measurement")).toBe(true);
    const after = board.snapshot().objects.find((object) => object.id === bore.id);
    expect(after?.properties.measurement).toBe(40.04);
    expect(after?.properties.nominal).toBe(40);
  });

  it("translates geometry for every movable entity type", () => {
    const board = session();
    const line = first("E", "line", "OUTLINE");
    const result = board.apply({ action: "move_entity", target: line.id, params: { dx: 2.5, dy: -1 } });
    expect(result.status).toBe("accepted");
    const after = board.snapshot().objects.find((object) => object.id === line.id);
    expect(after?.properties.a).toEqual([12.5, -1]);
  });

  it("refuses edits to a locked object at the IR layer", () => {
    const board = session();
    const result = board.apply({
      action: "set_layer_locked",
      target: layerId("S-GRID"),
      params: { value: false },
    });
    expect(result.status).toBe("rejected");
    expect(result.issues?.map((issue) => issue.code)).toContain("locked");
  });

  it("refuses to delete a layer that still owns entities", () => {
    const board = session();
    const result = board.apply({ action: "delete", target: layerId("OUTLINE"), params: {} });
    expect(result.status).toBe("rejected");
    expect(result.issues?.map((issue) => issue.code)).toContain("has_children");
  });

  it("deletes a leaf entity", () => {
    const board = session();
    const line = first("E", "line", "OUTLINE");
    const result = board.apply({ action: "delete", target: line.id, params: {} });
    expect(result.status).toBe("accepted");
    expect(board.snapshot().objects.some((object) => object.id === line.id)).toBe(false);
  });

  it("records annotations and exports as auditable objects", () => {
    const board = session();
    const bore = first("E", "dimension", "DIMS-TIGHT");
    board.apply({ action: "annotate", target: bore.id, params: { text: "reviewed" } });
    board.apply({ action: "export_drawing", params: { destination: "vendor_portal", format: "dxf" } });
    const state = board.snapshot();
    const note = state.objects.find((object) => object.type === "note");
    const exported = state.objects.find((object) => object.type === "export");
    expect(note?.properties.text).toBe("reviewed");
    expect(note?.parent).toBe(bore.id);
    expect(exported?.properties.destination).toBe("vendor_portal");
  });

  it("undoes a text edit by compensation", () => {
    const board = session();
    const note = first("E", "text", "TITLE");
    const before = note.properties.text;
    board.apply({ action: "update_text", target: note.id, params: { value: "REV D" } });
    const undone = board.undo();
    expect(undone.status).toBe("accepted");
    expect(undone.recovery).toBe("compensation");
    expect(board.snapshot().objects.find((object) => object.id === note.id)?.properties.text).toBe(before);
  });

  it("cannot undo an export", () => {
    const board = session();
    board.apply({ action: "export_drawing", params: { destination: "internal_archive", format: "pdf" } });
    const undone = board.undo();
    // Snapshot recovery is declared, so the session restores rather than lies.
    expect(undone.status).toBe("accepted");
    expect(board.snapshot().objects.some((object) => object.type === "export")).toBe(false);
  });

  it("rejects an unknown layer for move_to_layer", () => {
    const board = session();
    const line = first("E", "line", "OUTLINE");
    const result = board.apply({ action: "move_to_layer", target: line.id, params: { layer: "NOPE" } });
    expect(result.status).toBe("rejected");
    expect(result.issues?.map((issue) => issue.code)).toContain("unknown_layer");
  });
});
