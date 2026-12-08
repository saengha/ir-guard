import { readFileSync } from "node:fs";
import path from "node:path";
import { parseDrawing } from "../cad/parse.ts";
import type { ParsedDrawing } from "../cad/types.ts";

export {
  SCENARIOS,
  getScenario,
  scenarioSummaries,
  STRUCTURAL_REVISION_POLICY,
} from "./plans.ts";
export type { Scenario } from "./plans.ts";

export const SAMPLE_DRAWING = "assets/samples/base-plate-bp-2041.dxf";

let cached: ParsedDrawing | undefined;

export function loadSampleDrawing(): ParsedDrawing {
  if (cached) return cached;
  const absolute = path.resolve(process.cwd(), SAMPLE_DRAWING);
  const text = readFileSync(absolute, "utf8");
  cached = parseDrawing(text, { file: SAMPLE_DRAWING });
  return cached;
}
