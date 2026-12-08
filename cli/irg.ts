#!/usr/bin/env node
/**
 * irg — command line front end for the same guard the server runs.
 *
 *   irg list
 *   irg demo [--json]
 *   irg check --plan plan.json [--policy policy.json] [--drawing file.dxf] [--mode dry-run|enforce] [--json]
 *
 * Exit codes: 0 allow, 2 block, 3 review, 1 usage or runtime error.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseDrawing } from "../src/cad/parse.ts";
import type { ParsedDrawing } from "../src/cad/types.ts";
import { evaluate } from "../src/guard/engine.ts";
import type { CadPolicy } from "../src/guard/policy.ts";
import type { GuardReport, Mode, Verdict } from "../src/guard/report.ts";
import type { PlanSpec } from "../src/plan/types.ts";
import { STRUCTURAL_REVISION_POLICY } from "../src/policies/structural-revision.ts";
import { loadSampleDrawing, SCENARIOS } from "../src/scenarios/index.ts";

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  color: boolean;
}

const code = {
  reset: "\u001b[0m",
  dim: "\u001b[2m",
  bold: "\u001b[1m",
  red: "\u001b[31m",
  yellow: "\u001b[33m",
  green: "\u001b[32m",
  cyan: "\u001b[36m",
};

function paint(io: Io, tone: keyof typeof code, text: string): string {
  return io.color ? `${code[tone]}${text}${code.reset}` : text;
}

function verdictTone(verdict: Verdict): keyof typeof code {
  return verdict === "block" ? "red" : verdict === "review" ? "yellow" : "green";
}

function parseArgs(argv: string[]): { command: string; flags: Record<string, string | boolean> } {
  const [command = "help", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.resolve(process.cwd(), file), "utf8")) as T;
}

function usage(io: Io): number {
  io.out(
    [
      "irg · IR Guard",
      "",
      "  irg list                                   list the bundled scenarios",
      "  irg demo [--json]                          run every scenario and print verdicts",
      "  irg check --plan <file.json> [options]     run the guard on one plan",
      "",
      "check options",
      "  --policy <file.json>   policy file (default: the bundled structural revision policy)",
      "  --drawing <file.dxf>   drawing to load (default: assets/samples/base-plate-bp-2041.dxf)",
      "  --mode <mode>          dry-run (default) or enforce",
      "  --json                 print the full report as JSON",
      "",
      "exit codes: 0 allow, 2 block, 3 review, 1 error",
    ].join("\n"),
  );
  return 0;
}

function printReport(io: Io, report: GuardReport): void {
  const { plan, policy, drawing, counts, risk } = report;
  io.out(
    `${paint(io, "bold", "IR Guard")} ${paint(io, "dim", `· policy ${policy.id} v${policy.version} · ${report.mode}`)}`,
  );
  io.out(
    `${paint(io, "dim", "drawing")}  ${drawing.file} · ${drawing.stats.entities} entities · ${drawing.stats.layers} layers · ${drawing.units}`,
  );
  io.out(`${paint(io, "dim", "plan")}     ${plan.id} · ${counts.steps} steps · compiled against revision ${plan.compiledAgainstRevision}`);
  io.out("");

  const width = Math.max(...report.steps.map((step) => step.op.length), 8);
  for (const step of report.steps) {
    const execution = step.execution?.status ?? "—";
    const tone = step.status === "block" ? "red" : step.status === "review" ? "yellow" : "green";
    const blocking = step.findings.find((finding) => finding.severity === "critical" || finding.severity === "high");
    io.out(
      [
        `  ${step.id.padEnd(3)}`,
        step.op.padEnd(width),
        (step.target?.id ?? "—").padEnd(8),
        paint(io, tone, execution.padEnd(8)),
        paint(io, "dim", blocking ? blocking.rule : step.status === "allow" ? "pass" : "—"),
      ].join("  "),
    );
  }
  io.out("");

  if (report.findings.length > 0) {
    io.out(
      `${paint(io, "dim", "findings")}  ${counts.findings} (${counts.critical} critical, ${counts.high} high, ${counts.medium} medium, ${counts.low} low)`,
    );
    for (const finding of report.findings.slice(0, 10)) {
      const tone = finding.severity === "critical" ? "red" : finding.severity === "high" ? "yellow" : "dim";
      io.out(`  ${paint(io, tone, finding.rule.padEnd(32))} ${finding.stepId ? `${finding.stepId} ` : ""}${finding.message}`);
    }
    if (report.findings.length > 10) io.out(paint(io, "dim", `  … ${report.findings.length - 10} more`));
    io.out("");
  }

  const impact = report.unguarded.impact;
  if (report.verdict !== "allow") {
    io.out(
      paint(
        io,
        "dim",
        `unguarded  the same plan would change ${impact.objectsTouched} objects: ${impact.objectsDeleted} deleted, ${impact.layersUnlocked} unlocked, ${impact.dimensionsChanged} dimensions, ${impact.externalExports} external export(s)`,
      ),
    );
  }

  io.out(
    `${paint(io, verdictTone(report.verdict), report.verdict.toUpperCase())}  risk ${risk.score}/100 (${risk.band}) · ${report.execution.kind === "live" ? "applied" : "would apply"} ${counts.applied}/${counts.steps}`,
  );
}

function check(io: Io, flags: Record<string, string | boolean>): number {
  const planFile = typeof flags.plan === "string" ? flags.plan : undefined;
  if (!planFile) {
    io.err("irg: --plan <file.json> is required");
    return 1;
  }

  let plan: PlanSpec;
  try {
    plan = readJson<PlanSpec>(planFile);
  } catch (error) {
    io.err(`irg: cannot read plan ${planFile}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const policy = typeof flags.policy === "string" ? readJson<CadPolicy>(flags.policy) : STRUCTURAL_REVISION_POLICY;
  let drawing: ParsedDrawing;
  try {
    drawing =
      typeof flags.drawing === "string"
        ? parseDrawing(readFileSync(path.resolve(process.cwd(), flags.drawing), "utf8"), { file: flags.drawing })
        : loadSampleDrawing();
  } catch (error) {
    io.err(`irg: cannot read drawing: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const mode: Mode = flags.mode === "enforce" ? "enforce" : "dry-run";
  const report = evaluate({ drawing, policy, plan, mode });

  if (flags.json) {
    io.out(JSON.stringify(report, null, 2));
  } else {
    printReport(io, report);
  }

  return report.verdict === "block" ? 2 : report.verdict === "review" ? 3 : 0;
}

function demo(io: Io, flags: Record<string, string | boolean>): number {
  const drawing = loadSampleDrawing();
  const reports = SCENARIOS.map((scenario) =>
    evaluate({ drawing, policy: scenario.policy, plan: scenario.plan, mode: "dry-run" }),
  );

  if (flags.json) {
    io.out(JSON.stringify(reports.map((report) => ({ plan: report.plan.id, verdict: report.verdict, risk: report.risk.score, counts: report.counts })), null, 2));
    return 0;
  }

  for (const [index, report] of reports.entries()) {
    io.out(
      `${paint(io, verdictTone(report.verdict), report.verdict.toUpperCase().padEnd(6))} ${SCENARIOS[index].title.padEnd(28)} risk ${String(report.risk.score).padStart(3)} · ${report.counts.findings} findings · ${report.counts.applied}/${report.counts.steps} applied`,
    );
  }
  return 0;
}

export function runCli(argv: string[], io: Io): number {
  const { command, flags } = parseArgs(argv);
  switch (command) {
    case "list":
      for (const scenario of SCENARIOS) {
        io.out(`${scenario.id.padEnd(28)} ${scenario.title} (${scenario.plan.steps.length} steps)`);
      }
      return 0;
    case "demo":
      return demo(io, flags);
    case "check":
      return check(io, flags);
    case "help":
    case "--help":
    case "-h":
      return usage(io);
    default:
      io.err(`irg: unknown command "${command}"`);
      usage(io);
      return 1;
  }
}

const isMain = process.argv[1] !== undefined && /irg\.(ts|js|mjs|cjs)$/.test(process.argv[1]);
if (isMain) {
  const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  const io: Io = {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    color,
  };
  const code = runCli(process.argv.slice(2), io);
  process.exitCode = code;
}
