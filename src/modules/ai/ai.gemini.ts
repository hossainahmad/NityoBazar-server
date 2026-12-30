import { GoogleGenAI } from "@google/genai";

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
}

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const GEMINI_TIMEOUT_MS = 15_000;

function isTimeoutOrAbort(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    /timed? ?out|timeout|aborted/i.test(error.message)
  );
}

export function createGeminiChatClient(config: GeminiConfig): AiChatClient {
  const apiKey = config.apiKey?.trim();
  const model = config.model?.trim() || DEFAULT_MODEL;
  const configured = Boolean(apiKey);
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
        if (isTimeoutOrAbort(error)) {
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
      }
    },
  };
}
