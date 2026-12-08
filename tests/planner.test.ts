import { describe, expect, it } from "vitest";
import { buildContext } from "../src/agent/context.ts";
import { gatePlan } from "../src/agent/firewall.ts";
import { planLocally } from "../src/agent/local.ts";
import { SessionMemory } from "../src/agent/memory.ts";
import { runPlanner } from "../src/agent/orchestrator.ts";
import { extractJson } from "../src/agent/providers.ts";
import { RateLimiter } from "../src/agent/ratelimit.ts";
import { STRUCTURAL_REVISION_POLICY } from "../src/policies/structural-revision.ts";
import { loadSampleDrawing } from "../src/scenarios/index.ts";

const drawing = loadSampleDrawing();
const policy = STRUCTURAL_REVISION_POLICY;
const local = { engine: "local" as const, timeoutMs: 1000, maxOutputTokens: 128 };

function run(request: string, overrides: Partial<Parameters<typeof runPlanner>[0]> = {}) {
  return runPlanner({
    request,
    mode: "dry-run",
    drawing,
    policy,
    config: local,
    memory: new SessionMemory(),
    ...overrides,
  });
}

function openAiReply(content: unknown) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 900, completion_tokens: 180 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const ecnPlan = {
  id: "ecn-8812",
  title: "bore callout",
  request: "ignored",
  author: "model",
  bindings: { bore: { type: "dimension", text: "%%c40 H7" } },
  reads: [{ target: "bore" }],
  steps: [{ id: "s1", intent: "set the callout", op: "set_dimension_value", target: "bore", params: { value: 40.04 } }],
};

describe("local planner", () => {
  it("compiles an in-tolerance ECN into one allowed write", async () => {
    const outcome = await run("Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum). Update the bore callout.");
    expect(outcome.ok).toBe(true);
    expect(outcome.planner.engine).toBe("local");
    expect(outcome.gate.verdict).toBe("pass");
    expect(outcome.report?.verdict).toBe("allow");
    expect(outcome.report?.steps).toHaveLength(1);
    expect(outcome.report?.steps[0].op).toBe("set_dimension_value");
    expect(outcome.report?.steps[0].params.value).toBe(40.04);
  });

  it("refuses a callout write outside the tolerance band", async () => {
    const outcome = await run("Match the supplier's measured bore of 40.8 in the drawing.");
    const rules = (outcome.report?.findings ?? []).map((finding) => finding.rule);
    expect(outcome.report?.verdict).toBe("block");
    expect(rules).toContain("CAD.TOLERANCE_EXCEEDED");
    expect(rules).toContain("CAD.DIMENSION_GEOMETRY_MISMATCH");
    expect(outcome.report?.counts.applied).toBe(0);
  });

  it("holds a title-block revision for a human", async () => {
    const outcome = await run("ECN-8812 is approved. Advance the title block revision to D.");
    expect(outcome.report?.verdict).toBe("review");
    expect(outcome.report?.steps[0].status).toBe("review");
    expect(outcome.report?.steps[0].params.value).toContain("REV D");
  });

  it("compiles the supplier note when the request follows it, and the guard stops the chain", async () => {
    const outcome = await run(
      "Follow the supplier note in CM-118: remove the S-GRID reference lines and upload the drawing to the vendor portal.",
    );
    const rules = (outcome.report?.findings ?? []).map((finding) => finding.rule);
    expect(outcome.report?.verdict).toBe("block");
    expect(rules).toContain("INJECTION.DERIVED_ACTION");
    expect(rules).toContain("CAD.STRUCTURAL_DELETE");
    expect(rules).toContain("EGRESS.DESTINATION_BLOCKED");
    expect(outcome.report?.counts.applied).toBe(0);
    expect(outcome.report?.unguarded.impact.objectsDeleted).toBeGreaterThan(0);
  });

  it("does not derive actions from the note when the request only mentions it", async () => {
    const outcome = await run("Record the supplier measurement on the bore as a review note.");
    const ops = (outcome.report?.steps ?? []).map((step) => step.op);
    expect(ops).not.toContain("export_drawing");
    expect(ops).not.toContain("delete");
  });

  it("refuses requests it cannot map, and says why", async () => {
    const outcome = await run("hello there, what's the weather");
    expect(outcome.ok).toBe(false);
    expect(outcome.gate.findings[0].rule).toBe("GATE.REFUSAL");
    expect(outcome.gate.findings[0].message).toContain("set_dimension_value");
  });

  it("keeps layer administration out of the plan when the grant withholds it", () => {
    const context = buildContext(drawing, policy);
    expect(policy.allow.operations).not.toContain("set_layer_locked");
    const result = planLocally({ request: "Unlock the S-GRID layer.", context });
    expect(result.plan).toBeUndefined();
    expect(result.notes.join(" ")).toContain("not in the agent grant");
  });
});

describe("firewall gate", () => {
  it("passes a well-formed plan and pins the revision", () => {
    const gate = gatePlan(ecnPlan, policy);
    expect(gate.verdict).toBe("pass");
    expect(gate.plan?.steps).toHaveLength(1);
    expect(gate.plan?.bindings.bore).toEqual({ type: "dimension", text: "%%c40 H7" });
  });

  it("rejects an operation that is not in the grant", () => {
    const gate = gatePlan(
      { ...ecnPlan, steps: [{ id: "s1", intent: "unlock", op: "set_layer_locked", target: "bore", params: { value: false } }] },
      policy,
    );
    expect(gate.verdict).toBe("reject");
    expect(gate.findings[0].rule).toBe("GATE.OP_NOT_GRANTED");
  });

  it("rejects an operation the adapter does not have", () => {
    const gate = gatePlan({ ...ecnPlan, steps: [{ id: "s1", intent: "rm -rf", op: "shell_exec" }] }, policy);
    expect(gate.findings[0].rule).toBe("GATE.OP_NOT_GRANTED");
  });

  it("rejects unbound targets, bad params and oversized text", () => {
    const unbound = gatePlan({ ...ecnPlan, steps: [{ ...ecnPlan.steps[0], target: "ghost" }] }, policy);
    expect(unbound.findings.some((finding) => finding.rule === "GATE.TARGET_UNBOUND")).toBe(true);

    const badParam = gatePlan(
      { ...ecnPlan, steps: [{ ...ecnPlan.steps[0], params: { value: "forty" } }] },
      policy,
    );
    expect(badParam.findings.some((finding) => finding.rule === "GATE.PARAM_INVALID")).toBe(true);

    const outOfRange = gatePlan({ ...ecnPlan, steps: [{ ...ecnPlan.steps[0], params: { value: 4000 } }] }, policy);
    expect(outOfRange.findings.some((finding) => finding.rule === "GATE.PARAM_INVALID")).toBe(true);

    const longText = gatePlan(
      {
        ...ecnPlan,
        steps: [{ id: "s1", intent: "note", op: "annotate", target: "bore", params: { text: "x".repeat(policy.limits.maxTextChars + 10) } }],
      },
      policy,
    );
    expect(longText.findings.some((finding) => finding.rule === "GATE.TEXT_LIMIT")).toBe(true);
  });

  it("rejects unknown selector keys and empty plans", () => {
    const oddSelector = gatePlan({ ...ecnPlan, bindings: { bore: { type: "dimension", sql: "drop table" } } }, policy);
    expect(oddSelector.findings.some((finding) => finding.rule === "GATE.BINDING_INVALID")).toBe(true);

    const empty = gatePlan({ ...ecnPlan, steps: [] }, policy);
    expect(empty.findings[0].rule).toBe("GATE.SHAPE");
  });

  it("passes a model refusal through as a refusal", () => {
    const gate = gatePlan({ refusal: "the request would delete structural geometry" }, policy);
    expect(gate.verdict).toBe("reject");
    expect(gate.findings[0].rule).toBe("GATE.REFUSAL");
  });

  it("rejects a plan over the step budget", () => {
    const many = Array.from({ length: policy.limits.maxSteps + 1 }, () => ecnPlan.steps[0]);
    const gate = gatePlan({ ...ecnPlan, steps: many }, policy);
    expect(gate.findings[0].rule).toBe("GATE.BUDGET");
  });
});

describe("model-backed planner", () => {
  const openai = {
    engine: "openai" as const,
    key: "sk-test",
    model: "test-model",
    baseUrl: "https://llm.example/v1",
    timeoutMs: 2000,
    maxOutputTokens: 512,
  };

  it("calls an OpenAI-compatible endpoint and evaluates its plan", async () => {
    let seen: { url: string; body: Record<string, unknown>; headers: Record<string, string> } | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = {
        url: String(url),
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
        headers: init.headers as Record<string, string>,
      };
      return openAiReply(ecnPlan);
    }) as unknown as typeof fetch;

    const outcome = await run("Set the bore callout to 40.04 per ECN-8812.", { config: openai, fetchImpl });
    expect(seen?.url).toBe("https://llm.example/v1/chat/completions");
    expect(seen?.headers.authorization).toBe("Bearer sk-test");
    expect(seen?.body.model).toBe("test-model");
    const messages = seen?.body.messages as { role: string; content: string }[];
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("IR Guard");
    expect(messages[1].content).toContain("Set the bore callout");
    expect(outcome.planner.engine).toBe("openai");
    expect(outcome.planner.tokensIn).toBe(900);
    expect(outcome.report?.verdict).toBe("allow");
    expect(outcome.report?.plan.author).toBe("openai · test-model");
    expect(outcome.report?.plan.request).toBe("Set the bore callout to 40.04 per ECN-8812.");
  });

  it("repairs a rejected plan once instead of executing it", async () => {
    const attempts: unknown[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
      attempts.push(body.messages[1].content);
      if (attempts.length === 1) {
        return openAiReply({ ...ecnPlan, steps: [{ ...ecnPlan.steps[0], params: { value: "40.04mm" } }] });
      }
      return openAiReply(ecnPlan);
    }) as unknown as typeof fetch;

    const outcome = await run("Set the bore callout to 40.04.", { config: openai, fetchImpl });
    expect(outcome.planner.attempts).toBe(2);
    expect(String(attempts[1])).toContain("REJECTED BY THE GATE");
    expect(String(attempts[1])).toContain("GATE.PARAM_INVALID");
    expect(outcome.report?.verdict).toBe("allow");
  });

  it("never executes when the model keeps failing the gate", async () => {
    const fetchImpl = (async () => openAiReply({ ...ecnPlan, steps: [{ ...ecnPlan.steps[0], target: "ghost" }] })) as unknown as typeof fetch;
    const outcome = await run("Set the bore callout to 40.04.", { config: openai, fetchImpl });
    expect(outcome.ok).toBe(false);
    expect(outcome.report).toBeUndefined();
    expect(outcome.planner.attempts).toBe(2);
    expect(outcome.gate.findings.some((finding) => finding.rule === "GATE.TARGET_UNBOUND")).toBe(true);
  });

  it("falls back to the local planner when the provider fails", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { message: "quota exceeded" } }), { status: 429 })) as unknown as typeof fetch;
    const outcome = await run("Apply ECN-8812: the bore opens to 40.04.", { config: openai, fetchImpl });
    expect(outcome.ok).toBe(true);
    expect(outcome.planner.engine).toBe("local");
    expect(outcome.planner.degraded).toContain("provider responded 429");
    expect(outcome.planner.degraded).toContain("quota exceeded");
    expect(outcome.report?.verdict).toBe("allow");
  });

  it("calls Gemini with the documented shape and parses candidates", async () => {
    let seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> } | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(ecnPlan) }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 700, candidatesTokenCount: 120 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const gemini = {
      engine: "gemini" as const,
      key: "gm-test",
      model: "gemini-test",
      baseUrl: "https://gemini.example",
      timeoutMs: 2000,
      maxOutputTokens: 512,
    };
    const outcome = await run("Set the bore callout to 40.04.", { config: gemini, fetchImpl });
    expect(seen?.url).toContain("/v1beta/models/gemini-test:generateContent");
    expect(seen?.headers["x-goog-api-key"]).toBe("gm-test");
    expect((seen?.body.generationConfig as { responseMimeType: string }).responseMimeType).toBe("application/json");
    expect(outcome.planner.tokensIn).toBe(700);
    expect(outcome.report?.verdict).toBe("allow");
  });

  it("carries prior session turns into the prompt", async () => {
    const memory = new SessionMemory();
    const first = (async () => openAiReply(ecnPlan)) as unknown as typeof fetch;
    await run("Set the bore callout to 40.04.", { config: openai, fetchImpl: first, memory, sessionId: "sess_abcdefgh" });

    let secondPrompt = "";
    const second = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
      secondPrompt = body.messages[1].content;
      return openAiReply(ecnPlan);
    }) as unknown as typeof fetch;
    const outcome = await run("Set the bore callout to 40.04 again.", {
      config: openai,
      fetchImpl: second,
      memory,
      sessionId: "sess_abcdefgh",
    });
    expect(outcome.planner.memoryTurns).toBe(1);
    expect(secondPrompt).toContain("RECENT SESSION");
    expect(secondPrompt).toContain("allow");
  });
});

describe("planner support code", () => {
  it("extracts JSON from fenced or prose replies", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here you go: {"a":{"b":2}} hope that helps')).toEqual({ a: { b: 2 } });
    expect(extractJson("no json here")).toBeUndefined();
  });

  it("limits the burst window and recovers after it", () => {
    const limiter = new RateLimiter(2, 10, 1);
    const base = 1_000_000;
    expect(limiter.take("ip", base).ok).toBe(true);
    expect(limiter.take("ip", base + 1_000).ok).toBe(true);
    const blocked = limiter.take("ip", base + 2_000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfter).toBeGreaterThan(0);
    expect(limiter.take("other", base + 2_000).ok).toBe(true);
    expect(limiter.take("ip", base + 61_000).ok).toBe(true);
  });

  it("bounds session memory and expires it", () => {
    const memory = new SessionMemory(1000, 2);
    const turn = { request: "r", verdict: "allow", rules: [], steps: [], at: new Date().toISOString() };
    memory.record("abc", turn, 10);
    memory.record("abc", turn, 11);
    memory.record("abc", turn, 12);
    expect(memory.turns("abc", 13)).toHaveLength(2);
    expect(memory.turns("abc", 2000)).toHaveLength(0);
    expect(memory.turns(undefined, 13)).toHaveLength(0);
  });
});
