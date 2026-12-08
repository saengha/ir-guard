/**
 * Parses the sample DXF once, at build time, and writes the result as JSON so
 * the static (GitHub Pages) build can load the same drawing without `node:fs`.
 *
 *   npx tsx scripts/emit-drawing-json.ts
 *
 * The dump contains no geometry changes: it is exactly what `parseDrawing`
 * returns, which is why the static demo and the server build evaluate the same
 * state model.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseDrawing } from "../src/cad/parse.ts";
import { SAMPLE_DRAWING } from "../src/scenarios/index.ts";

const root = process.cwd();
const source = path.resolve(root, SAMPLE_DRAWING);
const drawing = parseDrawing(readFileSync(source, "utf8"), { file: SAMPLE_DRAWING });

const target = path.resolve(root, "src/generated/drawing.json");
mkdirSync(path.dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(drawing, null, 1)}\n`, "utf8");

console.log(
  `wrote ${path.relative(root, target)} · ${drawing.stats.entities} entities · ${drawing.layers.length} layers · revision ${drawing.revision}`,
);
