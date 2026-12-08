import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { handleApi } from "../src/server/api.ts";
const PORT = Number(process.env.PORT ?? 4173);
const HOST = process.env.HOST ?? "0.0.0.0";
const DIST = path.resolve(process.cwd(), "dist");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".dxf": "application/dxf",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

async function readBody(readable: NodeJS.ReadableStream, limit = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of readable) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("body_too_large");
    chunks.push(Buffer.from(chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function serveStatic(pathname: string): Promise<{ status: number; body: Buffer; type: string } | undefined> {
  const relative = pathname === "/" ? "/index.html" : pathname;
  const file = path.join(DIST, relative);
  if (!file.startsWith(DIST)) return undefined;
  try {
    const info = await stat(file);
    if (!info.isFile()) return undefined;
    return {
      status: 200,
      body: await readFile(file),
      type: TYPES[path.extname(file)] ?? "application/octet-stream",
    };
  } catch {
    return undefined;
  }
}

export function createGuardServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname.startsWith("/api/")) {
      let body: unknown;
      if (req.method === "POST") {
        let raw: string;
        try {
          raw = await readBody(req);
        } catch {
          res.statusCode = 413;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "body_too_large" }));
          return;
        }
        try {
          body = raw ? JSON.parse(raw) : undefined;
        } catch {
          res.statusCode = 400;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "invalid_json" }));
          return;
        }
      }
      // Behind a platform proxy the last hop is the proxy; take the first
      // forwarding entry, which is the client. Used only as a rate-limit key.
      const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
      const ip = forwarded || req.socket.remoteAddress || "unknown";
      const result = await handleApi(url.pathname, body, { ip });
      res.statusCode = result.status;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify(result.json));
      return;
    }

    const asset = await serveStatic(url.pathname);
    if (asset) {
      res.statusCode = asset.status;
      res.setHeader("content-type", asset.type);
      res.end(asset.body);
      return;
    }

    // Single page app: unknown paths fall back to the shell.
    const shell = await serveStatic("/index.html");
    if (shell) {
      res.statusCode = 200;
      res.setHeader("content-type", TYPES[".html"]);
      res.end(shell.body);
      return;
    }

    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end("Run `npm run build` first, then `npm start`.");
  });
}

const isMain = process.argv[1] && /main\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  createGuardServer().listen(PORT, HOST, () => {
    console.log(`IR Guard listening on http://localhost:${PORT}`);
  });
}
