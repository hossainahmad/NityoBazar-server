import { Router, type RequestHandler } from "express";

import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import type { AiChatClient } from "./ai.gemini.js";
import { getAiConversations, sendAiChatMessage } from "./ai.service.js";
import { aiChatSchema, type AiChatInput } from "./ai.validation.js";

export interface AiRouterDeps {
  chatClient: AiChatClient;
  dailyMessageLimit: number;
  /** Applied after authentication and before the Gemini call (IP rate limit). */
  chatLimiter?: RequestHandler | null;
}

export function createAiRouter(deps: AiRouterDeps): Router {
  const router = Router();

  router.use(requireAuth);

  router.get("/conversations", async (req, res) => {
    const user = req.user;
    if (!user) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
    }
    const result = await getAiConversations(user.id, {
      dailyMessageLimit: deps.dailyMessageLimit,
    });
    sendSuccess(res, result);
  });

  router.post(
    "/chat",
    ...(deps.chatLimiter ? [deps.chatLimiter] : []),
    validate({ body: aiChatSchema }),
    async (req, res) => {
      const user = req.user;
      if (!user) {
        throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
      }
      const input = getValidated<AiChatInput>(req, "body");
      const result = await sendAiChatMessage(user.id, input, {
        chatClient: deps.chatClient,
        dailyMessageLimit: deps.dailyMessageLimit,
      });
      sendSuccess(res, result);
    },
  );

  return router;
}
