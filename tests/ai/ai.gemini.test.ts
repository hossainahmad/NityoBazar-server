import { describe, expect, it, vi } from "vitest";

import { AppError } from "../../src/lib/app-error.js";
import { createGeminiChatClient, type GeminiGenerateRequest, type GeminiTransport } from "../../src/modules/ai/ai.gemini.js";

async function expectAppError(promise: Promise<unknown>, status: number, code: string): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.statusCode).toBe(status);
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`Expected AppError ${status} ${code}`);
}

describe("Gemini chat client seam", () => {
  it("reports not configured and refuses to call out without an API key", async () => {
    const blank = createGeminiChatClient({ apiKey: "   " });
    expect(blank.configured).toBe(false);
    await expectAppError(
      blank.generate({ systemInstruction: "rules", history: [], message: "hello" }),
      503,
      "AI_NOT_CONFIGURED",
    );

    const missing = createGeminiChatClient({});
    expect(missing.configured).toBe(false);
    await expectAppError(
      missing.generate({ systemInstruction: "rules", history: [], message: "hello" }),
      503,
      "AI_NOT_CONFIGURED",
    );
  });

  it("sends the system instruction, history, JSON response mode and timeout signal", async () => {
    const requests: GeminiGenerateRequest[] = [];
    const transport: GeminiTransport = {
      async generateContent(request) {
        requests.push(request);
        return { text: '  {"reply":"Try tomatoes","productIds":["abc"]}  ' };
      },
    };
    const client = createGeminiChatClient({ apiKey: "test-key", model: "gemini-test", transport });
    expect(client.configured).toBe(true);

    const text = await client.generate({
      systemInstruction: "strict rules",
      history: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
      ],
      message: "What is cheap?",
    });

    expect(text).toBe('{"reply":"Try tomatoes","productIds":["abc"]}');
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.model).toBe("gemini-test");
    expect(request.contents).toEqual([
      { role: "user", parts: [{ text: "Hi" }] },
      { role: "model", parts: [{ text: "Hello" }] },
      { role: "user", parts: [{ text: "What is cheap?" }] },
    ]);
    expect(request.config.systemInstruction).toBe("strict rules");
    expect(request.config.responseMimeType).toBe("application/json");
    expect(request.config.temperature).toBe(0.2);
    expect(request.config.abortSignal).toBeInstanceOf(AbortSignal);
    expect(request.config.abortSignal.aborted).toBe(false);
  });

  it("retries a transient upstream failure once and returns the retry result", async () => {
    let calls = 0;
    const client = createGeminiChatClient({
      apiKey: "test-key",
      retryDelayMs: 0,
      transport: {
        generateContent: async () => {
          calls += 1;
          if (calls === 1) {
            throw Object.assign(new Error("Service unavailable"), { status: 503 });
          }
          return { text: '{"reply":"Try rice","productIds":[]}' };
        },
      },
    });
    const text = await client.generate({
      systemInstruction: "rules",
      history: [],
      message: "hello",
    });
    expect(text).toBe('{"reply":"Try rice","productIds":[]}');
    expect(calls).toBe(2);
  });

  it("does not retry non-transient upstream failures", async () => {
    let calls = 0;
    const client = createGeminiChatClient({
      apiKey: "test-key",
      retryDelayMs: 0,
      transport: {
        generateContent: async () => {
          calls += 1;
          throw Object.assign(new Error("Invalid API key"), { status: 401 });
        },
      },
    });
    await expectAppError(
      client.generate({ systemInstruction: "rules", history: [], message: "hello" }),
      502,
      "AI_UPSTREAM_ERROR",
    );
    expect(calls).toBe(1);
  });

  it("maps empty responses to 502 AI_EMPTY_RESPONSE", async () => {
    const client = createGeminiChatClient({
      apiKey: "test-key",
      transport: { generateContent: async () => ({ text: "   " }) },
    });
    await expectAppError(
      client.generate({ systemInstruction: "rules", history: [], message: "hello" }),
      502,
      "AI_EMPTY_RESPONSE",
    );
  });

  it.each([
    ["TimeoutError name", Object.assign(new Error("request failed"), { name: "TimeoutError" })],
    ["AbortError name", Object.assign(new Error("request failed"), { name: "AbortError" })],
    ["timeout message", new Error("The operation timed out.")],
    ["aborted message", new Error("Request was aborted")],
  ])("maps %s to 504 AI_TIMEOUT", async (_label, error) => {
    const client = createGeminiChatClient({
      apiKey: "test-key",
      retryDelayMs: 0,
      transport: { generateContent: async () => Promise.reject(error) },
    });
    const appError = await expectAppError(
      client.generate({ systemInstruction: "rules", history: [], message: "hello" }),
      504,
      "AI_TIMEOUT",
    );
    expect(appError.message).toContain("took too long");
  });

  it("maps other upstream failures to a friendly 502 AI_UPSTREAM_ERROR without leaking details", async () => {
    const logger = { warn: vi.fn() };
    const client = createGeminiChatClient({
      apiKey: "test-key",
      retryDelayMs: 0,
      logger,
      transport: {
        generateContent: async () => {
          throw new Error("API key test-key invalid; internal quota stack");
        },
      },
    });
    const appError = await expectAppError(
      client.generate({ systemInstruction: "rules", history: [], message: "hello" }),
      502,
      "AI_UPSTREAM_ERROR",
    );
    expect(appError.message).toBe(
      "The shopping assistant is temporarily unavailable. Please try again in a moment.",
    );
    expect(appError.message).not.toContain("test-key");
    expect(logger.warn).toHaveBeenCalled();
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).not.toContain("test-key");
    expect(logged).toContain("[REDACTED]");
  });

  it("preserves AppError responses thrown by the transport", async () => {
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const client = createGeminiChatClient({
        apiKey: "test-key",
        transport: {
          generateContent: async () => {
            throw new AppError(503, "AI_NOT_CONFIGURED", "Not configured.");
          },
        },
      });
      await expectAppError(
        client.generate({ systemInstruction: "rules", history: [], message: "hello" }),
        503,
        "AI_NOT_CONFIGURED",
      );
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
