import fs from "fs";
import path from "path";
import os from "os";

/**
 * LLM provider adapter (backend only) — the ONLY file that talks to the LLM.
 *
 * Enterprise upgrade: the provider is now configuration-driven instead of
 * hard-wired to one SDK. Priority order:
 *   1. Env vars (OpenAI-compatible): SHEPHERD_AI_BASE_URL + SHEPHERD_AI_API_KEY
 *      (+ optional SHEPHERD_AI_MODEL, default "gpt-4o-mini") — works with
 *      OpenAI, Groq, DeepSeek, OpenRouter, Ollama, Azure OpenAI gateways…
 *   2. The z-ai-web-dev-sdk convention: a `.z-ai-config` JSON file
 *      ({baseUrl, apiKey}) in the project, home, or /etc directory.
 *
 * `providerHealth()` lets the admin console show exactly which source is
 * live (never the key itself) so "Shepherd is down" is diagnosable.
 * Model-agnostic interface: swap the implementation without touching the
 * orchestrator — function-calling is a strict JSON two-call protocol there.
 */

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type ProviderSource = "env" | "z-ai-config" | "none";

export interface ProviderConfig {
  source: ProviderSource;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

let cachedConfig: ProviderConfig | null = null;

function readZaiConfigFile(): { baseUrl: string; apiKey: string } | null {
  const candidates = [
    path.join(process.cwd(), ".z-ai-config"),
    path.join(os.homedir(), ".z-ai-config"),
    "/etc/.z-ai-config",
  ];
  for (const filePath of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8")) as { baseUrl?: string; apiKey?: string };
      if (parsed.baseUrl && parsed.apiKey) return { baseUrl: parsed.baseUrl, apiKey: parsed.apiKey };
    } catch {
      // missing/unreadable → try the next candidate
    }
  }
  return null;
}

/** Resolve + cache the active provider config (env vars win over config file). */
export function getProviderConfig(): ProviderConfig {
  if (cachedConfig) return cachedConfig;
  const envBase = process.env.SHEPHERD_AI_BASE_URL?.trim();
  const envKey = process.env.SHEPHERD_AI_API_KEY?.trim();
  if (envBase && envKey) {
    cachedConfig = {
      source: "env",
      baseUrl: envBase.replace(/\/+$/, ""),
      apiKey: envKey,
      model: process.env.SHEPHERD_AI_MODEL?.trim() || "gpt-4o-mini",
    };
    return cachedConfig;
  }

  // Zero-config fast free providers: drop ONE key in .env and Shepherd uses it.
  // These are OpenAI-compatible, so the rest of the adapter is unchanged.
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (groqKey) {
    cachedConfig = {
      source: "env",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: groqKey,
      model: process.env.SHEPHERD_AI_MODEL?.trim() || "llama-3.3-70b-versatile",
    };
    return cachedConfig;
  }
  const geminiKey = (process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY)?.trim();
  if (geminiKey) {
    cachedConfig = {
      source: "env",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: geminiKey,
      model: process.env.SHEPHERD_AI_MODEL?.trim() || "gemini-2.5-flash",
    };
    return cachedConfig;
  }
  const openrouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (openrouterKey) {
    cachedConfig = {
      source: "env",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: openrouterKey,
      model: process.env.SHEPHERD_AI_MODEL?.trim() || "meta-llama/llama-3.3-70b-instruct:free",
    };
    return cachedConfig;
  }

  const file = readZaiConfigFile();
  if (file) {
    cachedConfig = { source: "z-ai-config", ...file, model: process.env.SHEPHERD_AI_MODEL?.trim() || undefined };
    return cachedConfig;
  }
  cachedConfig = { source: "none" };
  return cachedConfig;
}

/**
 * GLM models think by default on Z.ai, adding seconds before the first token.
 * Shepherd's prompts already do the reasoning, so disable thinking when the
 * endpoint is Z.ai. Unknown fields are only sent for that provider — Groq and
 * Gemini reject them.
 */
function isZai(cfg: ProviderConfig): boolean {
  return /z\.ai/i.test(cfg.baseUrl ?? "");
}

function zaiSpeedExtras(cfg: ProviderConfig): Record<string, unknown> {
  return isZai(cfg) ? { thinking: { type: "disabled" } } : {};
}

/**
 * Optional faster model for the tool-routing call. On Groq, the 8B model is
 * ~10x faster for strict-JSON selection while the main model writes the answer.
 * Falls back to the configured model when unset.
 */
export function fastModelFor(cfg: ProviderConfig): string {
  return process.env.SHEPHERD_AI_FAST_MODEL?.trim() || cfg.model || "gpt-4o-mini";
}

/** Admin diagnostics — describes WHICH source is live, never the key. */
export function providerHealth(): {
  configured: boolean;
  source: ProviderSource;
  baseUrl?: string;
  model?: string;
} {
  const cfg = getProviderConfig();
  if (cfg.source === "none") return { configured: false, source: "none" };
  return {
    configured: true,
    source: cfg.source,
    baseUrl: cfg.baseUrl,
    model: cfg.model ?? "SDK default",
  };
}

/** Test-forgettable config clear — used after admin config changes. */
export function resetProviderCache() {
  cachedConfig = null;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

/** Hard cap on a single LLM request so a hung provider cannot stall a turn. */
const LLM_TIMEOUT_MS = 60_000;

let lastErrorLabel = "";

async function openAiCompatibleComplete(
  cfg: ProviderConfig,
  messages: LlmMessage[],
  opts?: { temperature?: number; model?: string },
): Promise<string> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: opts?.model ?? cfg.model ?? "gpt-4o-mini",
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...zaiSpeedExtras(cfg),
    }),
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`LLM HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as ChatCompletionResponse;
  return data.choices?.[0]?.message?.content ?? "";
}

/**
 * Streaming variant — invokes `onDelta` with each token AS IT ARRIVES from the
 * provider and resolves with the full text. First-token latency drops from
 * "full completion time" to "model time-to-first-token". Falls back to a
 * single-shot completion (one delta) for providers without SSE streaming.
 */
export async function llmStream(
  messages: LlmMessage[],
  opts: { temperature?: number; model?: string; onDelta: (text: string) => void },
): Promise<string> {
  const cfg = getProviderConfig();
  if (cfg.source === "none") {
    throw new Error(
      "LLM provider is not configured — set SHEPHERD_AI_BASE_URL and SHEPHERD_AI_API_KEY (or create .z-ai-config).",
    );
  }

  if (cfg.source === "env") {
    const wire = messages.map((m) => ({ role: m.role, content: m.content }));
    for (let attempt = 1; attempt <= 2; attempt++) {
      let received = 0;
      let acc = "";
      try {
        const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({
            model: opts.model ?? cfg.model ?? "gpt-4o-mini",
            messages: wire,
            stream: true,
            ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
            ...zaiSpeedExtras(cfg),
          }),
          signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
        });
        if (!res.ok || !res.body) {
          const body = await res.text().catch(() => "");
          throw new Error(`LLM HTTP ${res.status}: ${body.slice(0, 200)}`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let done = false;
        while (!done) {
          const { value, done: rdDone } = await reader.read();
          done = rdDone;
          buf += decoder.decode(value ?? new Uint8Array(), { stream: true });
          let idx;
          while ((idx = buf.indexOf("\n")) !== -1) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (payload === "[DONE]") continue;
            try {
              const chunk = JSON.parse(payload) as {
                choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
              };
              const delta = chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? "";
              if (delta) {
                received += delta.length;
                acc += delta;
                opts.onDelta(delta);
              }
            } catch {
              // ignore malformed keep-alive fragments
            }
          }
        }
        if (received > 0) return acc;
        lastErrorLabel = "Empty LLM stream";
      } catch (err) {
        lastErrorLabel = err instanceof Error ? err.message : "LLM stream failed";
        // a stream that already delivered tokens cannot be retried cleanly
        if (received > 0) throw err;
      }
      if (attempt >= 2) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(lastErrorLabel || "LLM stream failed");
  }

  // z-ai SDK convention — no SSE streaming surface; single-shot then one delta.
  const text = await llmComplete(messages, { temperature: opts.temperature });
  if (text) opts.onDelta(text);
  return text;
}

export async function llmComplete(messages: LlmMessage[], opts?: { temperature?: number; model?: string }): Promise<string> {
  const cfg = getProviderConfig();
  if (cfg.source === "none") {
    throw new Error(
      "LLM provider is not configured — set SHEPHERD_AI_BASE_URL and SHEPHERD_AI_API_KEY (or create .z-ai-config).",
    );
  }
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      let text: string;
      if (cfg.source === "env") {
        text = await openAiCompatibleComplete(cfg, messages, opts);
      } else {
        // z-ai SDK convention — system prompts ride as the first assistant message.
        const zaiModule = await import("z-ai-web-dev-sdk");
        const zai = await zaiModule.default.create();
        const completion = await zai.chat.completions.create({
          messages: messages.map((m) => ({
            role: m.role === "system" ? ("assistant" as const) : m.role,
            content: m.content,
          })),
          thinking: { type: "disabled" },
          ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}),
        } as Parameters<typeof zai.chat.completions.create>[0]);
        text = completion.choices?.[0]?.message?.content ?? "";
      }
      if (text.trim()) return text;
      lastError = new Error("Empty LLM response");
    } catch (err) {
      lastError = err;
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt));
  }
  throw lastError instanceof Error ? lastError : new Error("LLM call failed");
}

/** Extract the first JSON object from a model reply (tolerates prose/fences). */
export function extractJson(text: string): Record<string, unknown> | null {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  if (start === -1) return null;
  // walk to the matching closing brace
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(cleaned.slice(start, i + 1)) as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
