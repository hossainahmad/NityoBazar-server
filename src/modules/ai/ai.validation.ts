import { z } from "zod";

export const MAX_AI_MESSAGE_LENGTH = 1000;
export const MAX_AI_HISTORY_MESSAGES = 20;

export const aiChatSchema = z.object({
  message: z
    .string({ error: "Message is required." })
    .trim()
    .min(1, "Message must be at least 1 character.")
    .max(MAX_AI_MESSAGE_LENGTH, `Message must be at most ${MAX_AI_MESSAGE_LENGTH} characters.`),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"], { error: "History role must be user or assistant." }),
        content: z
          .string({ error: "History content is required." })
          .trim()
          .min(1, "History content must be at least 1 character.")
          .max(MAX_AI_MESSAGE_LENGTH, `History content must be at most ${MAX_AI_MESSAGE_LENGTH} characters.`),
      }),
    )
    .max(MAX_AI_HISTORY_MESSAGES, `History can contain at most ${MAX_AI_HISTORY_MESSAGES} messages.`)
    .optional(),
});

export type AiChatInput = z.infer<typeof aiChatSchema>;
