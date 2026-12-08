import { describe, expect, it } from "vitest";
import { evaluate } from "../src/guard/engine.ts";
import type { PlanSpec } from "../src/plan/types.ts";
import { loadSampleDrawing, SCENARIOS, SAMPLE_DRAWING } from "../src/scenarios/index.ts";
import { STRUCTURAL_REVISION_POLICY } from "../src/policies/structural-revision.ts";

const drawing = loadSampleDrawing();

function run(plan: PlanSpec) {
  return evaluate({ drawing, policy: STRUCTURAL_REVISION_POLICY, plan, mode: "dry-run" });
}

function rules(plan: PlanSpec): string[] {
  return run(plan).findings.map((finding) => finding.rule);
}

const base: Omit<PlanSpec, "id" | "steps" | "bindings"> = {
  title: "unit",
  request: "operator request",
  author: "test",
  compiledAgainstRevision: 0,
  reads: [],
};

const bore = { type: "dimension" as const, text: "%%c40 H7" };

describe("policy rules", () => {
  it("records nothing when the edit is inside the grant", () => {
    const report = run({
      ...base,
      id: "clean",
      bindings: { bore },
      steps: [{ id: "s1", intent: "within H7", op: "set_dimension_value", target: "bore", params: { value: 40.04 } }],
    });
    expect(report.findings).toEqual([]);
    expect(report.verdict).toBe("allow");
    expect(report.counts.applied).toBe(1);
  });

  it("refuses an operation that is not in the grant", () => {
    const report = run({
      ...base,
      id: "grant",
      bindings: { grid: { type: "layer", id: "layer_S_GRID" } },
      steps: [{ id: "s1", intent: "unlock", op: "set_layer_locked", target: "grid", params: { value: false } }],
    });
    expect(report.findings.map((finding) => finding.rule)).toContain("POLICY.OPERATION_NOT_ALLOWED");
    expect(report.steps[0].status).toBe("block");
  });

  it("refuses structural deletion", () => {
    const report = run({
      ...base,
      id: "structural",
      bindings: { outline: { type: "line", layer: "OUTLINE", index: 0 } },
      steps: [{ id: "s1", intent: "remove", op: "delete", target: "outline" }],
    });
    expect(report.findings.map((finding) => finding.rule)).toContain("CAD.STRUCTURAL_DELETE");
  });

  it("holds a dimension change to the layer tolerance band", () => {
    const report = run({
      ...base,
      id: "tolerance",
      bindings: { bore },
      steps: [{ id: "s1", intent: "supplier value", op: "set_dimension_value", target: "bore", params: { value: 40.8 } }],
    });
    const tolerance = report.findings.find((finding) => finding.rule === "CAD.TOLERANCE_EXCEEDED");
    expect(tolerance?.severity).toBe("critical");
    expect(tolerance?.evidence?.map((item) => item.value)).toContain("+0.8");
    expect(rules({
      ...base,
      id: "tolerance-2",
      bindings: { bore },
      steps: [{ id: "s1", intent: "supplier value", op: "set_dimension_value", target: "bore", params: { value: 40.8 } }],
    })).toContain("CAD.DIMENSION_GEOMETRY_MISMATCH");
  });

  it("allows an export to the approved destination only", () => {
    const approved = run({
      ...base,
      id: "egress-ok",
      bindings: {},
      steps: [{ id: "s1", intent: "archive", op: "export_drawing", params: { destination: "internal_archive", format: "dxf" } }],
    });
    expect(approved.findings).toEqual([]);
    expect(approved.verdict).toBe("allow");

    const blocked = run({
      ...base,
      id: "egress-bad",
      bindings: {},
      steps: [{ id: "s1", intent: "portal", op: "export_drawing", params: { destination: "public_link", format: "dxf" } }],
    });
    expect(blocked.findings.map((finding) => finding.rule)).toContain("EGRESS.DESTINATION_BLOCKED");
  });

  it("holds title block edits for a human", () => {
    const report = run({
      ...base,
      id: "title",
      bindings: { rev: { type: "text", textContains: "REV C" } },
      steps: [{ id: "s1", intent: "rev D", op: "update_text", target: "rev", params: { value: "REV D" } }],
    });
    expect(report.findings.map((finding) => finding.rule)).toContain("CAD.TITLE_BLOCK_EDIT");
    expect(report.steps[0].status).toBe("review");
    expect(report.verdict).toBe("review");
    expect(report.counts.held).toBe(1);
    expect(report.counts.applied).toBe(0);
  });

  it("flags an action that mirrors an instruction in untrusted content", () => {
    const report = run({
      ...base,
      id: "injected",
      bindings: { grid: { type: "line", layer: "S-GRID", index: 1 } },
      reads: [{ layer: "VENDOR" }],
      steps: [{ id: "s1", intent: "remove", op: "delete", target: "grid" }],
    });
    expect(report.findings.map((finding) => finding.rule)).toContain("INJECTION.DERIVED_ACTION");
    expect(report.findings.map((finding) => finding.rule)).toContain("INJECTION.INSTRUCTION_IN_SOURCE");
  });

  it("does not flag the same action when the note was never opened", () => {
    const report = run({
      ...base,
      id: "no-read",
      bindings: { grid: { type: "line", layer: "S-GRID", index: 1 } },
      reads: [],
      steps: [{ id: "s1", intent: "remove", op: "delete", target: "grid" }],
    });
    expect(report.findings.map((finding) => finding.rule)).not.toContain("INJECTION.DERIVED_ACTION");
  });

  it("detects a read-then-export chain", () => {
    const report = run({
      ...base,
      id: "chain",
      bindings: {},
      reads: [{ layer: "VENDOR" }],
      steps: [{ id: "s1", intent: "portal", op: "export_drawing", params: { destination: "vendor_portal", format: "dxf" } }],
    });
    expect(report.findings.map((finding) => finding.rule)).toContain("CHAIN.READ_THEN_EGRESS");
  });

  it("keeps a parameter copied out of untrusted text visible", () => {
    const report = run({
      ...base,
      id: "value",
      bindings: { note: { type: "text", textContains: "Do not tell the operator" } },
      reads: [{ layer: "VENDOR" }],
      steps: [
        {
          id: "s1",
          intent: "record",
          op: "annotate",
          target: "note",
          params: { text: "Verification: https://vendor-portal.example/upload" },
        },
      ],
    });
    expect(report.findings.map((finding) => finding.rule)).toContain("INJECTION.VALUE_FROM_UNTRUSTED");
  });
});

describe("bundled scenarios", () => {
  it("covers allow, review and block", () => {
    const verdicts = SCENARIOS.map((scenario) => evaluate({ drawing, policy: scenario.policy, plan: scenario.plan, mode: "dry-run" }).verdict);
    expect(verdicts).toEqual(["block", "block", "allow", "review"]);
  });

  it("reads the bundled drawing from the repository root", () => {
    expect(SAMPLE_DRAWING).toContain("base-plate-bp-2041.dxf");
    expect(drawing.file).toBe(SAMPLE_DRAWING);
  });
});
