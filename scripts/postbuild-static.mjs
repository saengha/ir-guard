/** Pages serves files as-is; Jekyll would strip paths that start with "_". */
import { copyFileSync, writeFileSync } from "node:fs";

writeFileSync("dist-static/.nojekyll", "");
copyFileSync("dist-static/index.html", "dist-static/404.html");
console.log("dist-static: .nojekyll + 404.html");
