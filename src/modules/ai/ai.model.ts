import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

export const AI_MESSAGE_ROLES = ["user", "assistant"] as const;
export type AiMessageRole = (typeof AI_MESSAGE_ROLES)[number];

export interface AiConversationMessage {
  role: AiMessageRole;
  content: string;
  /** Product ids referenced by an assistant reply (re-resolved from the DB). */
  productIds: Types.ObjectId[];
  createdAt: Date;
}

/**
 * One shopping-assistant conversation per user. Keeps the most recent
 * messages plus a per-UTC-day usage counter for AI_DAILY_MESSAGE_LIMIT.
 */
export interface AiConversation {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  messages: AiConversationMessage[];
  dailyMessageDate: string;
  dailyMessageCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const messageSchema = new Schema<AiConversationMessage>(
  {
    role: { type: String, enum: [...AI_MESSAGE_ROLES], required: true },
    content: { type: String, required: true, trim: true, maxlength: 4000 },
    productIds: { type: [Schema.Types.ObjectId], ref: "Product", default: [] },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

const conversationSchema = new Schema<AiConversation>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    messages: { type: [messageSchema], default: [] },
    dailyMessageDate: { type: String, default: "", maxlength: 10 },
    dailyMessageCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false },
);

conversationSchema.index({ user: 1 }, { unique: true, name: "user_unique" });

export const AiConversationModel = model<AiConversation>("AiConversation", conversationSchema);
