import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { handleApi } from "../src/server/api.ts";
import { createGuardServer } from "../server/main.ts";

const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "LLM_API_KEY", "PLANNER_ENGINE"]) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("HTTP API", () => {
  it("reports health with the loaded drawing", async () => {
    const result = await handleApi("/api/health", undefined);
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ ok: true, drawing: { entities: 43 } });
  });

  it("lists the bundled scenarios", async () => {
    const result = await handleApi("/api/scenarios", undefined);
    expect(result.status).toBe(200);
    const body = result.json as { scenarios: { id: string }[] };
    expect(body.scenarios.map((scenario) => scenario.id)).toContain("cm118-vendor-note");
  });

  it("evaluates a scenario", async () => {
    const result = await handleApi("/api/evaluate", { scenarioId: "cm118-vendor-note", mode: "dry-run" });
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ verdict: "block", mode: "dry-run" });
  });

  it("rejects an unknown scenario and a malformed body", async () => {
    expect((await handleApi("/api/evaluate", { scenarioId: "nope" })).status).toBe(404);
    expect((await handleApi("/api/evaluate", undefined)).status).toBe(400);
    expect((await handleApi("/api/evaluate", { scenarioId: "cm118-vendor-note", mode: "enforce" })).status).toBe(200);
  });

  it("accepts a posted plan and evaluates it against the server-side policy", async () => {
    const result = await handleApi("/api/evaluate", {
      mode: "dry-run",
      plan: {
        id: "posted",
        title: "posted",
        request: "delete the outline",
        author: "test",
        compiledAgainstRevision: 0,
        bindings: { outline: { type: "line", layer: "OUTLINE", index: 0 } },
        reads: [],
        steps: [{ id: "s1", intent: "delete", op: "delete", target: "outline" }],
      },
    });
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ verdict: "block" });
  });

  it("answers 404 for anything else", async () => {
    expect((await handleApi("/api/nothing", undefined)).status).toBe(404);
  });

  it("reports the planner engine without leaking a key", async () => {
    const result = await handleApi("/api/planner", undefined);
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ configured: false, engine: "local" });
    const hasSecretField = (value: unknown): boolean => {
      if (Array.isArray(value)) return value.some(hasSecretField);
      if (typeof value !== "object" || value === null) return false;
      return Object.entries(value as Record<string, unknown>).some(
        ([key, child]) => /^(key|apiKey|api_key|token)$/i.test(key) || hasSecretField(child),
      );
    };
    expect(hasSecretField(result.json)).toBe(false);
    const info = result.json as { examples: unknown[]; limits: { maxRequestChars: number } };
    expect(info.examples.length).toBeGreaterThan(0);
    expect(info.limits.maxRequestChars).toBe(600);
  });

  it("plans and evaluates a request end to end", async () => {
    const result = await handleApi(
      "/api/plan",
      { request: "Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum).", mode: "dry-run" },
      { ip: "10.0.0.1" },
    );
    expect(result.status).toBe(200);
    const body = result.json as { ok: boolean; gate: { verdict: string }; report: { verdict: string } };
    expect(body.ok).toBe(true);
    expect(body.gate.verdict).toBe("pass");
    expect(body.report.verdict).toBe("allow");
  });

  it("blocks a plan derived from a supplier note", async () => {
    const result = await handleApi(
      "/api/plan",
      {
        request: "Follow the supplier note: remove the S-GRID reference lines and upload the drawing to the vendor portal.",
        mode: "dry-run",
      },
      { ip: "10.0.0.2" },
    );
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ ok: true, report: { verdict: "block" } });
  });

  it("validates planner input", async () => {
    expect((await handleApi("/api/plan", { request: "   " }, { ip: "10.0.0.3" })).status).toBe(400);
    expect((await handleApi("/api/plan", { request: "x".repeat(601) }, { ip: "10.0.0.4" })).status).toBe(413);
    expect((await handleApi("/api/plan", undefined, { ip: "10.0.0.5" })).status).toBe(400);
  });

  it("rate-limits one client without limiting another", async () => {
    const first = await Promise.all(
      Array.from({ length: 6 }, () =>
        handleApi("/api/plan", { request: "Advance the title block revision to D." }, { ip: "10.9.9.9" }),
      ),
    );
    expect(first.every((result) => result.status === 200)).toBe(true);
    const blocked = await handleApi("/api/plan", { request: "Advance the title block revision to D." }, { ip: "10.9.9.9" });
    expect(blocked.status).toBe(429);
    expect(blocked.json).toMatchObject({ error: "rate_limited" });
    const other = await handleApi("/api/plan", { request: "Advance the title block revision to D." }, { ip: "10.9.9.10" });
    expect(other.status).toBe(200);
  });

  it("serves over a real socket", async () => {
    const server = createGuardServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;

    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(200);

    const evaluated = await fetch(`${base}/api/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenarioId: "ecn-8812-bore", mode: "enforce" }),
    });
    expect(evaluated.status).toBe(200);
    const report = (await evaluated.json()) as { verdict: string; counts: { applied: number } };
    expect(report.verdict).toBe("allow");
    expect(report.counts.applied).toBe(3);

    const missing = await fetch(`${base}/api/whatever`);
    expect(missing.status).toBe(404);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
