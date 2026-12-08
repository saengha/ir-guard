import path from "node:path";
import { defineConfig, type Plugin } from "vitest/config";
import react from "@vitejs/plugin-react";

const root = import.meta.dirname;
const scir = path.resolve(root, "vendor/software-control-ir/src");

/**
 * Mounts the same request handler the production server uses, so `npm run dev`
 * is a single process and the web UI never re-implements the guard.
 */
function guardApi(): Plugin {
  return {
    name: "ir-guard-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        const url = new URL(req.url, "http://localhost");
        let body: unknown;
        if (req.method === "POST") {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const raw = Buffer.concat(chunks).toString("utf8");
          try {
            body = raw ? JSON.parse(raw) : undefined;
          } catch {
            res.statusCode = 400;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: "invalid_json" }));
            return;
          }
        }
        const { handleApi } = await server.ssrLoadModule("/src/server/api.ts");
        const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
        const result = await handleApi(url.pathname, body, {
          ip: forwarded || req.socket.remoteAddress || "unknown",
        });
        res.statusCode = result.status;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.end(JSON.stringify(result.json));
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // `--mode static` builds the GitHub Pages demo: no API middleware, absolute
  // base path, and the guard bundled into the page (see src/server/local-api.ts).
  const staticDemo = mode === "static";
  return {
    base: staticDemo ? "/ir-guard/" : "/",
    plugins: [react(), ...(staticDemo ? [] : [guardApi()])],
    resolve: {
      alias: {
        "@scir": scir,
        "@": path.resolve(root, "src"),
      },
    },
    server: {
      // Bind the loopback name explicitly: some sandboxes have no resolver entry
      // for "localhost" and Vite would fail to start.
      host: "127.0.0.1",
      port: 5178,
      strictPort: true,
    },
    build: {
      outDir: staticDemo ? "dist-static" : "dist",
      emptyOutDir: true,
    },
    test: {
      environment: "node",
      include: ["tests/**/*.test.ts"],
      testTimeout: 20000,
      alias: {
        "@scir": scir,
        "@": path.resolve(root, "src"),
      },
    },
  };
});
