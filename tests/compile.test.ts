import { describe, expect, it } from "vitest";
import { compilePlan, resolveBindings } from "../src/plan/compile.ts";
import type { PlanSpec } from "../src/plan/types.ts";
import { loadSampleDrawing } from "../src/scenarios/index.ts";
import { buildDrawingObjects, DRAWING_ID } from "../src/domain/model.ts";

const drawing = loadSampleDrawing();
const state = {
  revision: 0,
  objects: buildDrawingObjects(drawing),
  selection: [DRAWING_ID],
};

const plan: PlanSpec = {
  id: "compile",
  title: "compile",
  request: "request",
  author: "test",
  bindings: {
    bore: { type: "dimension", text: "%%c40 H7" },
    grid: { type: "line", layer: "S-GRID", index: 1 },
    rev: { type: "text", textContains: "REV C" },
    missing: { type: "text", textContains: "NOT IN THIS DRAWING" },
  },
  reads: [{ layer: "VENDOR" }, { target: "bore" }],
  steps: [
    { id: "s1", intent: "one", op: "set_dimension_value", target: "bore", params: { value: 40.04 } },
    { id: "s2", intent: "two", op: "delete", target: "grid" },
    { id: "s3", intent: "three", op: "select" },
  ],
};

describe("plan compiler", () => {
  it("binds symbolic aliases to the ids the DXF produced", () => {
    const { resolved, errors } = resolveBindings(plan, state);
    expect(resolved.bore).toMatch(/^E[0-9A-F]+$/);
    expect(resolved.grid).toMatch(/^E[0-9A-F]+$/);
    expect(resolved.rev).toMatch(/^E[0-9A-F]+$/);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("missing");
  });

  it("pins only the first action to the plan revision", () => {
    const { resolved } = resolveBindings(plan, state);
    const compiled = compilePlan(plan, state, resolved);
    expect(compiled.actions[0].action.expectedRevision).toBe(0);
    expect(compiled.actions[1].action.expectedRevision).toBeUndefined();
    expect(compiled.actions[2].action.target).toBeUndefined();
  });

  it("expands a layer read into every entity on that layer", () => {
    const { resolved } = resolveBindings(plan, state);
    const compiled = compilePlan(plan, state, resolved);
    const vendor = compiled.reads.filter((read) => read.target.properties.layer === "VENDOR");
    expect(vendor).toHaveLength(4);
  });

  it("reports a target that could not be bound", () => {
    const { resolved } = resolveBindings(plan, state);
    const broken: PlanSpec = {
      ...plan,
      steps: [{ id: "s1", intent: "x", op: "select", target: "missing" }],
    };
    const compiled = compilePlan(broken, state, resolved);
    expect(compiled.errors.join(" ")).toContain("was not bound");
  });

  it("picks the nth match when a selector is intentionally broad", () => {
    const { resolved } = resolveBindings(plan, state);
    const gridIds = state.objects.filter((object) => object.properties.layer === "S-GRID").map((object) => object.id);
    expect(resolved.grid).toBe(gridIds[1]);
  });
});
