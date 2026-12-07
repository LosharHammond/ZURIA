// FILE: lib/ai/groq.ts
// Server-only — Groq SDK singleton and generation utilities.

import Groq from "groq-sdk";
import { createLogger } from "@/lib/observability/logger";

const logger = createLogger("ai:groq");

// ─── Model Constants ──────────────────────────────────────────────────────────

export const GROQ_FAST_MODEL     = "openai/gpt-oss-20b";
export const GROQ_ADVANCED_MODEL = "openai/gpt-oss-120b";
export const GROQ_GUARD_MODEL    = "meta-llama/llama-prompt-guard-2-22m";

// ─── Types ────────────────────────────────────────────────────────────────────

export type GroqModel = "fast" | "advanced" | "guard";

export interface GroqGenerateOptions {
  model: GroqModel;
  maxTokens?: number;
  temperature?: number;
  systemPrompt?: string;
  jsonObject?: boolean;
  maxAttempts?: 1 | 2 | 3;
}

export interface GroqGenerateResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

// ─── Availability Check ───────────────────────────────────────────────────────

export function isGroqAvailable(): boolean {
  return typeof process !== "undefined" &&
    !!process.env.GROQ_API_KEY &&
    process.env.GROQ_API_KEY.trim().length > 0;
}

// ─── Lazy Singleton ───────────────────────────────────────────────────────────

let _groqClient: Groq | null = null;

export function getGroqClient(): Groq {
  if (_groqClient) return _groqClient;

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error("[groq] GROQ_API_KEY is not set or empty");
  }

  // Retries are managed below; avoid multiplying them inside the SDK.
  _groqClient = new Groq({ apiKey, maxRetries: 0 });
  return _groqClient;
}

// ─── Model String Resolver ────────────────────────────────────────────────────

function resolveModelString(model: GroqModel): string {
  switch (model) {
    case "fast":     return process.env.GROQ_FAST_MODEL?.trim() || GROQ_FAST_MODEL;
    case "advanced": return process.env.GROQ_ADVANCED_MODEL?.trim() || GROQ_ADVANCED_MODEL;
    case "guard":    return GROQ_GUARD_MODEL;
  }
}

// ─── Sleep Helper ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Core Generate Function ───────────────────────────────────────────────────

/**
 * Generate a completion via Groq.
 *
 * - Falls back to null if Groq is unavailable.
 * - At most 3 attempts for transient errors, with exponential backoff.
 * - Quota/auth/model errors return immediately without retry storms.
 * - Each attempt has a 15-second timeout.
 * - Never throws — returns null on any unrecoverable error.
 */
export async function groqGenerate(
  prompt: string,
  options: GroqGenerateOptions,
): Promise<GroqGenerateResult | null> {
  if (!isGroqAvailable()) return null;

  const modelString = resolveModelString(options.model);
  const backoffDelays = [100, 200, 400];
  const timeoutMs = 15_000;

  const maxAttempts = options.maxAttempts ?? 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const startMs = Date.now();

    try {
      const client = getGroqClient();

      const messages: Array<{ role: "system" | "user"; content: string }> = [];
      if (options.systemPrompt) {
        messages.push({ role: "system", content: options.systemPrompt });
      }
      messages.push({ role: "user", content: prompt });

      const timeoutSignal = AbortSignal.timeout(timeoutMs);

      const completion = await client.chat.completions.create(
        {
          model:       modelString,
          // GPT-OSS counts reasoning tokens in the completion budget. The old
          // 80/220-token limits could exhaust it before producing a reply.
          max_completion_tokens: modelString.startsWith("openai/gpt-oss-")
            ? Math.max(options.maxTokens ?? 512, 1024)
            : options.maxTokens ?? 512,
          ...(modelString.startsWith("openai/gpt-oss-")
            ? { reasoning_effort: "low" as const, include_reasoning: false }
            : {}),
          temperature: options.temperature ?? 0.6,
          messages,
          ...(options.jsonObject ? { response_format: { type: "json_object" as const } } : {}),
        },
        { signal: timeoutSignal },
      );

      const latencyMs = Date.now() - startMs;

      const text = completion.choices[0]?.message?.content?.trim() ?? "";
      if (!text) {
        // Empty response — treat as a soft failure and retry
        if (attempt < maxAttempts - 1) {
          await sleep(backoffDelays[attempt] ?? 400);
          continue;
        }
        return null;
      }

      const inputTokens  = completion.usage?.prompt_tokens     ?? 0;
      const outputTokens = completion.usage?.completion_tokens ?? 0;

      return {
        text,
        model: modelString,
        inputTokens,
        outputTokens,
        latencyMs,
      };
    } catch (err: unknown) {
      const latencyMs = Date.now() - startMs;
      const status = typeof err === "object" && err !== null && "status" in err
        ? Number(err.status) : undefined;
      // Log metadata only: SDK errors can contain user prompts or credentials.
      logger.warn("Groq completion failed", { attempt: attempt + 1, latencyMs, status });
      if (status && status >= 400 && status < 500 && status !== 408) return null;

      if (attempt < maxAttempts - 1) {
        await sleep(backoffDelays[attempt] ?? 400);
        continue;
      }

      return null;
    }
  }

  return null;
}
