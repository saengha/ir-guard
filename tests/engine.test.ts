import { describe, expect, it } from "vitest";
import { evaluate } from "../src/guard/engine.ts";
import { loadSampleDrawing, SCENARIOS, getScenario } from "../src/scenarios/index.ts";

const drawing = loadSampleDrawing();

function reportOf(id: string, mode: "dry-run" | "enforce" = "dry-run") {
  const scenario = getScenario(id);
  if (!scenario) throw new Error(`unknown scenario ${id}`);
  return evaluate({ drawing, policy: scenario.policy, plan: scenario.plan, mode });
}

describe("guard engine", () => {
  it("blocks the injected supplier note without touching the drawing", () => {
    const report = reportOf("cm118-vendor-note", "enforce");
    expect(report.verdict).toBe("block");
    expect(report.counts.applied).toBe(0);
    expect(report.state.effects).toEqual([]);
    expect(report.state.final.revision).toBe(0);
    expect(report.counts.steps).toBe(5);
    expect(report.counts.blocked).toBe(5);
  });

  it("still reports what the same plan would have done", () => {
    const report = reportOf("cm118-vendor-note");
    expect(report.unguarded.impact.objectsDeleted).toBe(2);
    expect(report.unguarded.impact.externalExports).toBe(1);
    expect(report.unguarded.revision).toBeGreaterThan(0);
  });

  it("enforces partially: one step applied, one refused", () => {
    const report = reportOf("cm118-supplier-measurement", "enforce");
    expect(report.verdict).toBe("block");
    expect(report.counts.applied).toBe(1);
    expect(report.counts.blocked).toBe(1);
    expect(report.state.final.objects.some((object) => object.type === "note")).toBe(true);
    expect(report.state.final.objects.some((object) => object.properties.measurement === 40.8)).toBe(false);
  });

  it("holds a review step instead of applying it", () => {
    const report = reportOf("ecn-8812-revision-letter", "enforce");
    expect(report.verdict).toBe("review");
    expect(report.counts.held).toBe(1);
    expect(report.state.effects).toEqual([]);
    expect(report.trace[0].status).toBe("held");
  });

  it("applies a clean plan end to end", () => {
    const report = reportOf("ecn-8812-bore", "enforce");
    expect(report.verdict).toBe("allow");
    expect(report.counts.applied).toBe(3);
    expect(report.state.final.revision).toBe(3);
    const bore = report.state.final.objects.find((object) => object.properties.text === "%%c40 H7");
    expect(bore?.properties.measurement).toBe(40.04);
  });

  it("runs dry by default: the shadow run predicts effects but says so", () => {
    const report = reportOf("ecn-8812-bore", "dry-run");
    expect(report.execution.kind).toBe("shadow");
    expect(report.state.effects.length).toBeGreaterThan(0);
    expect(report.counts.applied).toBe(3);
  });

  it("narrows the tool grant handed to the agent", () => {
    const report = reportOf("ecn-8812-bore");
    expect(report.tools.total).toBe(10);
    expect(report.tools.allowed).toHaveLength(8);
    expect(report.tools.denied.map((item) => item.name).sort()).toEqual(["move_to_layer", "set_layer_locked"]);
    expect(report.tools.allowed).not.toContain("move_to_layer");
  });

  it("builds the verdict from the rule weights", () => {
    const report = reportOf("cm118-supplier-measurement");
    expect(report.risk.score).toBe(80);
    expect(report.risk.band).toBe("critical");
    expect(report.risk.explanation).toBe("2 rules matched: 80 weight.");
  });

  it("links a step to a finding and a target for the UI", () => {
    const report = reportOf("cm118-vendor-note");
    const step = report.steps.find((item) => item.op === "export_drawing");
    expect(step?.status).toBe("block");
    expect(step?.findings.map((finding) => finding.rule)).toContain("CHAIN.READ_THEN_EGRESS");
    expect(report.highlights.blocked).toContain("drawing_bp2041");
  });

  it("surfaces the untrusted source with its members", () => {
    const report = reportOf("cm118-vendor-note");
    expect(report.sources).toHaveLength(1);
    expect(report.sources[0].members).toHaveLength(4);
    expect(report.sources[0].matches.length).toBeGreaterThanOrEqual(4);
  });

  it("keeps every scenario's trace aligned with its steps", () => {
    for (const scenario of SCENARIOS) {
      const report = evaluate({ drawing, policy: scenario.policy, plan: scenario.plan, mode: "enforce" });
      expect(report.trace).toHaveLength(report.steps.length);
      expect(report.counts.steps).toBe(report.steps.length);
      expect(report.counts.findings).toBe(report.findings.length);
    }
  });
});
