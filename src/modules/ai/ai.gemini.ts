import { GoogleGenAI } from "@google/genai";
import type { Logger } from "pino";

import { AppError } from "../../lib/app-error.js";

export interface AiGenerateHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiGenerateInput {
  systemInstruction: string;
  history: AiGenerateHistoryMessage[];
  message: string;
}

/**
 * Gemini seam. Tests inject a deterministic fake; real deployments call
 * @google/genai server-side with the API key that never reaches the client.
 */
export interface AiChatClient {
  readonly configured: boolean;
  generate(input: AiGenerateInput): Promise<string>;
}

export interface GeminiGenerateRequest {
  model: string;
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>;
  config: {
    systemInstruction: string;
    responseMimeType: string;
    temperature: number;
    abortSignal: AbortSignal;
  };
}

/** Minimal transport seam around `models.generateContent` for tests. */
export interface GeminiTransport {
  generateContent(request: GeminiGenerateRequest): Promise<{ text?: string }>;
}

export interface GeminiConfig {
  apiKey?: string;
  model?: string;
  transport?: GeminiTransport;
  logger?: Pick<Logger, "warn">;
  /** Override for tests; production waits briefly before retrying. */
  retryDelayMs?: number;
}

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const GEMINI_TIMEOUT_MS = 25_000;
const MAX_GENERATE_ATTEMPTS = 2;
const DEFAULT_RETRY_DELAY_MS = 400;
const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);

function isTimeoutOrAbort(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    /timed? ?out|timeout|aborted/i.test(error.message)
  );
}

function upstreamErrorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  for (const value of [candidate.status, candidate.statusCode, candidate.code]) {
    if (typeof value === "number" && Number.isInteger(value)) return value;
  }
  return undefined;
}

function isRetryableError(error: unknown): boolean {
  if (isTimeoutOrAbort(error)) return true;
  const status = upstreamErrorStatus(error);
  if (status !== undefined) return RETRYABLE_STATUS_CODES.has(status);
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  if (
    typeof code === "string" &&
    /^(ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_)/.test(code)
  ) {
    return true;
  }
  return /fetch failed|network|socket|connection reset/i.test(error.message);
}

function sanitizeUpstreamMessage(error: unknown, apiKey: string | undefined): string {
  let message = error instanceof Error ? error.message : String(error);
  if (apiKey) message = message.split(apiKey).join("[REDACTED]");
  return message
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]")
    .replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]")
    .slice(0, 500);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createGeminiChatClient(config: GeminiConfig): AiChatClient {
  const apiKey = config.apiKey?.trim();
  const model = config.model?.trim() || DEFAULT_MODEL;
  const configured = Boolean(apiKey);
  const retryDelayMs = config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const sdkClient = configured && !config.transport ? new GoogleGenAI({ apiKey }) : null;
  const transport: GeminiTransport | null =
    config.transport ??
    (sdkClient
      ? {
          generateContent: (request) => sdkClient.models.generateContent(request),
        }
      : null);

  return {
    configured,

    async generate(input: AiGenerateInput): Promise<string> {
      if (!configured || !transport) {
        throw new AppError(
          503,
          "AI_NOT_CONFIGURED",
          "The shopping assistant is not configured on this server yet.",
        );
      }

      const contents: GeminiGenerateRequest["contents"] = [
        ...input.history.map((entry) => ({
          role: entry.role === "assistant" ? ("model" as const) : ("user" as const),
          parts: [{ text: entry.content }],
        })),
        { role: "user", parts: [{ text: input.message }] },
      ];

      let lastError: unknown;

      for (let attempt = 1; attempt <= MAX_GENERATE_ATTEMPTS; attempt += 1) {
        try {
          const response = await transport.generateContent({
            model,
            contents,
            config: {
              systemInstruction: input.systemInstruction,
              responseMimeType: "application/json",
              temperature: 0.2,
              abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
            },
          });

          const text = response.text?.trim();
          if (!text) {
            throw new AppError(
              502,
              "AI_EMPTY_RESPONSE",
              "The shopping assistant returned an empty answer. Please try again.",
            );
          }
          return text;
        } catch (error) {
          if (error instanceof AppError) throw error;
          lastError = error;
          const retryable = isRetryableError(error) && attempt < MAX_GENERATE_ATTEMPTS;
          const timedOut = isTimeoutOrAbort(error);
          config.logger?.warn(
            {
              attempt,
              maxAttempts: MAX_GENERATE_ATTEMPTS,
              willRetry: retryable,
              errName: error instanceof Error ? error.name : "UnknownError",
              errStatus: upstreamErrorStatus(error),
              errMessage: sanitizeUpstreamMessage(error, apiKey),
            },
            timedOut ? "Gemini request timed out" : "Gemini request failed",
          );
          if (!retryable) break;
          if (retryDelayMs > 0) await wait(retryDelayMs);
        }
      }

      if (isTimeoutOrAbort(lastError)) {
        throw new AppError(
          504,
          "AI_TIMEOUT",
          "The shopping assistant took too long to respond. Please try again.",
        );
      }
      throw new AppError(
        502,
        "AI_UPSTREAM_ERROR",
        "The shopping assistant is temporarily unavailable. Please try again in a moment.",
      );
    },
  };
}
