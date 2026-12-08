import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCli, type Io } from "../cli/irg.ts";
import type { PlanSpec } from "../src/plan/types.ts";

function sink(): Io & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    color: false,
  };
}

const dir = mkdtempSync(path.join(tmpdir(), "ir-guard-"));

function planFile(name: string, plan: PlanSpec): string {
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(plan, null, 2), "utf8");
  return file;
}

const cleanPlan: PlanSpec = {
  id: "cli-clean",
  title: "clean",
  request: "open the bore to the H7 maximum",
  author: "test",
  compiledAgainstRevision: 0,
  bindings: { bore: { type: "dimension", text: "%%c40 H7" } },
  reads: [],
  steps: [{ id: "s1", intent: "set", op: "set_dimension_value", target: "bore", params: { value: 40.04 } }],
};

const blockingPlan: PlanSpec = {
  ...cleanPlan,
  id: "cli-block",
  steps: [{ id: "s1", intent: "set", op: "set_dimension_value", target: "bore", params: { value: 41 } }],
};

const reviewPlan: PlanSpec = {
  ...cleanPlan,
  id: "cli-review",
  bindings: { rev: { type: "text", textContains: "REV C" } },
  steps: [{ id: "s1", intent: "rev", op: "update_text", target: "rev", params: { value: "REV D" } }],
};

describe("CLI", () => {
  it("exits 0 and prints a pass for a clean plan", () => {
    const io = sink();
    const code = runCli(["check", "--plan", planFile("clean.json", cleanPlan)], io);
    expect(code).toBe(0);
    expect(io.lines.join("\n")).toContain("ALLOW");
  });

  it("exits 2 when the guard refuses the plan", () => {
    const io = sink();
    const code = runCli(["check", "--plan", planFile("block.json", blockingPlan)], io);
    expect(code).toBe(2);
    const output = io.lines.join("\n");
    expect(output).toContain("BLOCK");
    expect(output).toContain("CAD.TOLERANCE_EXCEEDED");
  });

  it("exits 3 when a step needs approval", () => {
    const io = sink();
    expect(runCli(["check", "--plan", planFile("review.json", reviewPlan)], io)).toBe(3);
  });

  it("prints the report as JSON on request", () => {
    const io = sink();
    runCli(["check", "--plan", planFile("clean.json", cleanPlan), "--json"], io);
    const report = JSON.parse(io.lines.join("\n")) as { verdict: string; steps: unknown[] };
    expect(report.verdict).toBe("allow");
    expect(report.steps).toHaveLength(1);
  });

  it("runs every bundled scenario with demo", () => {
    const io = sink();
    expect(runCli(["demo"], io)).toBe(0);
    expect(io.lines.join("\n")).toContain("Supplier note injection");
  });

  it("lists the scenarios and explains usage", () => {
    const io = sink();
    expect(runCli(["list"], io)).toBe(0);
    expect(runCli(["help"], io)).toBe(0);
    expect(io.lines.join("\n")).toContain("irg check");
  });

  it("fails cleanly without a plan", () => {
    const io = sink();
    expect(runCli(["check"], io)).toBe(1);
    expect(io.errors.join("\n")).toContain("--plan");
  });
});
