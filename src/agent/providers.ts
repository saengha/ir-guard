import type { PlannerEngine } from "./types.ts";

export interface ProviderConfig {
  engine: PlannerEngine;
  model?: string;
  key?: string;
  baseUrl?: string;
  timeoutMs: number;
  maxOutputTokens: number;
  /** Why the local planner is in use, when it is. */
  reason?: string;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_TOKENS = 2048;

/**
 * Provider selection is environment-only: the browser never sees a key, and a
 * deployment without one still runs the whole loop through the local planner.
 *
 *   GEMINI_API_KEY | GOOGLE_API_KEY          → Gemini generateContent
 *   LLM_API_KEY (+ LLM_BASE_URL, LLM_MODEL)  → any OpenAI-compatible chat endpoint
 *   PLANNER_ENGINE=local                     → force the deterministic planner
 */
export function readProviderConfig(env: Record<string, string | undefined> = process.env): ProviderConfig {
  const timeoutMs = numberOr(env.LLM_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const maxOutputTokens = numberOr(env.LLM_MAX_OUTPUT_TOKENS, DEFAULT_MAX_TOKENS);
  const forced = (env.PLANNER_ENGINE ?? "").toLowerCase();

  if (forced === "local") {
    return { engine: "local", timeoutMs, maxOutputTokens, reason: "PLANNER_ENGINE=local" };
  }

  const geminiKey = env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY;
  if (geminiKey) {
    return {
      engine: "gemini",
      key: geminiKey,
      model: env.GEMINI_MODEL ?? env.LLM_MODEL ?? "gemini-2.5-flash",
      baseUrl: env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com",
      timeoutMs,
      maxOutputTokens,
    };
  }

  if (env.LLM_API_KEY) {
    return {
      engine: "openai",
      key: env.LLM_API_KEY,
      model: env.LLM_MODEL ?? "gpt-4o-mini",
      baseUrl: (env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
      timeoutMs,
      maxOutputTokens,
    };
  }

  return { engine: "local", timeoutMs, maxOutputTokens, reason: "no model key configured" };
}

function numberOr(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return !value || !Number.isFinite(parsed) || parsed <= 0 ? fallback : parsed;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface ModelCallInput {
  system: string;
  user: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface ModelCallOutput {
  text: string;
  tokensIn?: number;
  tokensOut?: number;
}

/** One bounded model call. No retries here: the orchestrator owns the retry budget. */
export async function callModel(config: ProviderConfig, input: ModelCallInput): Promise<ModelCallOutput> {
  if (config.engine === "local" || !config.key) throw new ProviderError("no model provider is configured");

  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new ProviderError("fetch is not available in this runtime");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  const onAbort = () => controller.abort();
  input.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    if (config.engine === "gemini") return await callGemini(config, input, fetchImpl, controller.signal);
    return await callOpenAiCompatible(config, input, fetchImpl, controller.signal);
  } catch (cause) {
    if (cause instanceof ProviderError) throw cause;
    if (controller.signal.aborted && !input.signal?.aborted) {
      throw new ProviderError(`model call timed out after ${config.timeoutMs}ms`, 504);
    }
    if (input.signal?.aborted) throw new ProviderError("request aborted", 499);
    throw new ProviderError(cause instanceof Error ? cause.message : String(cause));
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
  }
}

async function callGemini(
  config: ProviderConfig,
  input: ModelCallInput,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<ModelCallOutput> {
  const url = `${config.baseUrl}/v1beta/models/${encodeURIComponent(config.model ?? "gemini-2.5-flash")}:generateContent`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": config.key! },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: input.system }] },
      contents: [{ role: "user", parts: [{ text: input.user }] }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: config.maxOutputTokens,
        responseMimeType: "application/json",
      },
    }),
    signal,
  });

  const body = await readJson(response);
  if (!response.ok) throw new ProviderError(describeProviderError(body, response.status), response.status);

  const candidate = (body as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[] }).candidates?.[0];
  const text = (candidate?.content?.parts ?? []).map((part) => part.text ?? "").join("");
  if (!text.trim()) {
    const reason = candidate?.finishReason ?? "empty candidate";
    throw new ProviderError(`gemini returned no text (${reason})`, 502);
  }
  const usage = (body as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }).usageMetadata;
  return { text, tokensIn: usage?.promptTokenCount, tokensOut: usage?.candidatesTokenCount };
}

async function callOpenAiCompatible(
  config: ProviderConfig,
  input: ModelCallInput,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<ModelCallOutput> {
  const response = await fetchImpl(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.key!}` },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.1,
      max_tokens: config.maxOutputTokens,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ],
    }),
    signal,
  });

  const body = await readJson(response);
  if (!response.ok) throw new ProviderError(describeProviderError(body, response.status), response.status);

  const payload = body as {
    choices?: { message?: { content?: string | null }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = payload.choices?.[0]?.message?.content ?? "";
  if (!text.trim()) throw new ProviderError(`chat endpoint returned no text (${payload.choices?.[0]?.finish_reason ?? "empty"})`, 502);
  return { text, tokensIn: payload.usage?.prompt_tokens, tokensOut: payload.usage?.completion_tokens };
}

async function readJson(response: Response): Promise<unknown> {
  const raw = await response.text();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return { raw: raw.slice(0, 300) };
  }
}

function describeProviderError(body: unknown, status: number): string {
  const record = body as { error?: { message?: string } | string; message?: string; raw?: string };
  const message =
    (typeof record?.error === "object" ? record.error?.message : record?.error) ?? record?.message ?? record?.raw;
  const suffix = typeof message === "string" && message.trim() ? `: ${message.slice(0, 240)}` : "";
  return `provider responded ${status}${suffix}`;
}

/** Pulls the first JSON object out of a model reply, fences and prose included. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to the scanning path
  }
  const fenced = trimmed.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(fenced);
  } catch {
    // keep scanning
  }
  const start = fenced.indexOf("{");
  if (start === -1) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < fenced.length; index += 1) {
    const char = fenced[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(fenced.slice(start, index + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}
