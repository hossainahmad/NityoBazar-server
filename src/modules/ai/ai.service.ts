import { Types, type PipelineStage } from "mongoose";

import { AppError } from "../../lib/app-error.js";
import { ProductModel } from "../products/product.model.js";
import { AiConversationModel, type AiConversation } from "./ai.model.js";
import type { AiChatClient } from "./ai.gemini.js";
import type { AiChatInput } from "./ai.validation.js";

export interface AiProductCard {
  id: string;
  name: string;
  slug: string;
  description: string;
  images: string[];
  unit: string;
  regularPrice: number;
  discountedPrice: number | null;
  effectivePrice: number;
  discountPercent: number;
  stock: number;
  inStock: boolean;
  lowStock: boolean;
  category: { id: string; name: string; slug: string };
  store: { id: string; name: string; slug: string };
  createdAt: Date;
  updatedAt: Date;
}

export interface AiServiceDeps {
  chatClient: AiChatClient;
  dailyMessageLimit: number;
}

export interface AiConversationMessageView {
  role: "user" | "assistant";
  content: string;
  productIds: string[];
  products: AiProductCard[];
  createdAt: string;
}

export interface AiConversationView {
  id: string;
  messages: AiConversationMessageView[];
  createdAt: string;
  updatedAt: string;
}

export interface AiUsage {
  date: string;
  used: number;
  limit: number;
  remaining: number;
}

export interface AiConversationsResult {
  conversations: AiConversationView[];
  usage: AiUsage;
}

export interface AiChatResult {
  reply: string;
  productIds: string[];
  products: AiProductCard[];
  usage: AiUsage;
}

const MAX_STORED_MESSAGES = 40;
const MAX_CONTEXT_MESSAGES = 10;
const MAX_RECOMMENDED_PRODUCTS = 6;
const MAX_CATALOGUE_CONTEXT = 30;
const MAX_AVAILABLE_PRODUCTS = 120;

export function aiDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

const DISCOUNT_CONDITION = {
  $and: [
    { $isNumber: "$discountedPrice" },
    { $gt: ["$regularPrice", 0] },
    { $lt: ["$discountedPrice", "$regularPrice"] },
  ],
};

const AVAILABLE_PRODUCT_PIPELINE: PipelineStage[] = [
  { $match: { isActive: true, stock: { $gt: 0 } } },
  {
    $addFields: {
      effectivePrice: { $cond: [DISCOUNT_CONDITION, "$discountedPrice", "$regularPrice"] },
      discountPercent: {
        $cond: [
          DISCOUNT_CONDITION,
          {
            $round: [
              {
                $multiply: [
                  { $divide: [{ $subtract: ["$regularPrice", "$discountedPrice"] }, "$regularPrice"] },
                  100,
                ],
              },
              0,
            ],
          },
          0,
        ],
      },
      lowStock: { $lte: ["$stock", "$lowStockThreshold"] },
    },
  },
  {
    $lookup: {
      from: "stores",
      localField: "store",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, slug: 1, isActive: 1 } }],
      as: "storeDoc",
    },
  },
  { $unwind: "$storeDoc" },
  { $match: { "storeDoc.isActive": true } },
  {
    $lookup: {
      from: "categories",
      localField: "category",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, slug: 1, isActive: 1 } }],
      as: "categoryDoc",
    },
  },
  { $unwind: "$categoryDoc" },
  { $match: { "categoryDoc.isActive": true } },
  { $sort: { createdAt: -1, _id: 1 } },
  { $limit: MAX_AVAILABLE_PRODUCTS },
  {
    $project: {
      _id: 0,
      id: { $toString: "$_id" },
      name: 1,
      slug: 1,
      description: 1,
      images: { $ifNull: ["$images", []] },
      unit: 1,
      regularPrice: 1,
      discountedPrice: { $cond: [DISCOUNT_CONDITION, "$discountedPrice", null] },
      effectivePrice: 1,
      discountPercent: 1,
      stock: 1,
      inStock: { $literal: true },
      lowStock: 1,
      category: {
        id: { $toString: "$categoryDoc._id" },
        name: "$categoryDoc.name",
        slug: "$categoryDoc.slug",
      },
      store: {
        id: { $toString: "$storeDoc._id" },
        name: "$storeDoc.name",
        slug: "$storeDoc.slug",
      },
      createdAt: 1,
      updatedAt: 1,
    },
  },
];

async function loadAvailableProducts(): Promise<AiProductCard[]> {
  return ProductModel.aggregate<AiProductCard>(AVAILABLE_PRODUCT_PIPELINE);
}

function formatBdt(poisha: number): string {
  const taka = poisha / 100;
  return `BDT ${Number.isInteger(taka) ? taka.toFixed(0) : taka.toFixed(2)}`;
}

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "for", "with", "under", "over", "from", "show", "find",
  "want", "need", "some", "please", "price", "stock", "buy", "give", "me", "my", "i",
  "is", "are", "do", "you", "have", "any", "what", "which", "can", "cheap", "best",
  "good", "available", "in", "of", "to", "on", "at", "about", "recommend", "suggest",
]);

function messageTokens(message: string): string[] {
  return [
    ...new Set(
      message
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 2 && !STOP_WORDS.has(token)),
    ),
  ];
}

function rankProductsForMessage(products: AiProductCard[], message: string): AiProductCard[] {
  const tokens = messageTokens(message);
  if (tokens.length === 0) return products.slice(0, MAX_CATALOGUE_CONTEXT);

  const scored = products.map((product, index) => {
    const name = product.name.toLowerCase();
    const description = product.description.toLowerCase();
    const category = product.category.name.toLowerCase();
    const store = product.store.name.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (name.includes(token)) score += 6;
      if (category.includes(token)) score += 3;
      if (store.includes(token)) score += 2;
      if (description.includes(token)) score += 1;
    }
    return { product, score, index };
  });

  const relevant = scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.product);
  const remaining = scored
    .filter((entry) => entry.score === 0)
    .map((entry) => entry.product);

  return [...relevant, ...remaining].slice(0, MAX_CATALOGUE_CONTEXT);
}

function buildSystemInstruction(contextProducts: AiProductCard[]): string {
  const catalogueLines = contextProducts.map((product) => {
    const priceLine =
      product.discountedPrice !== null && product.discountedPrice < product.regularPrice
        ? `${formatBdt(product.effectivePrice)} (discounted from ${formatBdt(product.regularPrice)})`
        : formatBdt(product.effectivePrice);
    return [
      `ID: ${product.id}`,
      `Name: ${product.name}`,
      `Store: ${product.store.name}`,
      `Category: ${product.category.name}`,
      `Unit: ${product.unit}`,
      `Price: ${priceLine}`,
      `Stock: ${product.stock}`,
      `Description: ${product.description.replace(/\s+/g, " ").slice(0, 220)}`,
    ].join(" | ");
  });

  return [
    "You are NityoBazar's grocery shopping assistant for customers in Bangladesh.",
    "Help customers find groceries from the real NityoBazar catalogue below.",
    "",
    "STRICT RULES:",
    "- Only recommend products that appear in the CATALOGUE section below.",
    "- Never invent products, brands, prices, discounts, stock levels, stores, delivery times or policies.",
    "- Quote prices only as shown in the catalogue and include the unit when useful.",
    "- Use the exact product ID shown for every product you mention; never invent or modify IDs.",
    "- If the catalogue has nothing suitable, say so honestly and suggest browsing the shop.",
    "- Keep the reply friendly, concise and practical (at most 180 words).",
    "- Respond with valid JSON only, in this exact shape:",
    '  {"reply": string, "productIds": string[]}',
    "- `productIds` must contain only IDs of products you actually recommend in `reply` (at most 6).",
    "",
    "CATALOGUE:",
    catalogueLines.length > 0 ? catalogueLines.join("\n") : "(No products are currently available.)",
  ].join("\n");
}

interface ParsedAiResponse {
  reply: string;
  productIds: string[];
}

function parseAiResponse(raw: string): ParsedAiResponse {
  const trimmed = raw.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutFence);
  } catch {
    // Non-JSON text is still a usable reply; product cards are resolved from ids only.
    return { reply: withoutFence, productIds: [] };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { reply: "", productIds: [] };
  }
  const record = parsed as { reply?: unknown; productIds?: unknown };
  const reply = typeof record.reply === "string" ? record.reply.trim() : "";
  if (reply.length === 0) {
    return { reply: "", productIds: [] };
  }
  const productIds = Array.isArray(record.productIds)
    ? record.productIds.filter((id): id is string => typeof id === "string")
    : [];
  return { reply, productIds };
}

function requireConversationDate(): string {
  return aiDateKey();
}

function computeUsage(conversation: AiConversation | null, limit: number, date: string): AiUsage {
  const used =
    conversation && conversation.dailyMessageDate === date ? conversation.dailyMessageCount : 0;
  return { date, used, limit, remaining: Math.max(0, limit - used) };
}

function presentMessages(
  conversation: AiConversation,
  productMap: Map<string, AiProductCard>,
): AiConversationMessageView[] {
  return conversation.messages.map((message) => {
    const productIds = (message.productIds ?? []).map((id) => id.toString());
    return {
      role: message.role,
      content: message.content,
      productIds,
      products: productIds
        .map((id) => productMap.get(id))
        .filter((product): product is AiProductCard => Boolean(product)),
      createdAt: (message.createdAt instanceof Date
        ? message.createdAt
        : new Date(message.createdAt)
      ).toISOString(),
    };
  });
}

export async function getAiConversations(
  userId: string,
  deps: Pick<AiServiceDeps, "dailyMessageLimit">,
): Promise<AiConversationsResult> {
  const [conversation, products] = await Promise.all([
    AiConversationModel.findOne({ user: userId }).lean(),
    loadAvailableProducts(),
  ]);
  const date = requireConversationDate();
  const productMap = new Map(products.map((product) => [product.id, product]));

  return {
    conversations: conversation
      ? [
          {
            id: conversation._id.toString(),
            messages: presentMessages(conversation, productMap),
            createdAt: (conversation.createdAt instanceof Date
              ? conversation.createdAt
              : new Date(conversation.createdAt)
            ).toISOString(),
            updatedAt: (conversation.updatedAt instanceof Date
              ? conversation.updatedAt
              : new Date(conversation.updatedAt)
            ).toISOString(),
          },
        ]
      : [],
    usage: computeUsage(conversation, deps.dailyMessageLimit, date),
  };
}

export async function sendAiChatMessage(
  userId: string,
  input: AiChatInput,
  deps: AiServiceDeps,
): Promise<AiChatResult> {
  if (!deps.chatClient.configured) {
    throw new AppError(
      503,
      "AI_NOT_CONFIGURED",
      "The shopping assistant is not configured on this server yet.",
    );
  }

  const date = requireConversationDate();
  const existing = await AiConversationModel.findOne({ user: userId });
  const usageBefore = computeUsage(existing, deps.dailyMessageLimit, date);
  if (usageBefore.used >= deps.dailyMessageLimit) {
    throw new AppError(
      429,
      "AI_DAILY_LIMIT_REACHED",
      `You have reached today's limit of ${deps.dailyMessageLimit} assistant messages. Please try again tomorrow.`,
      { limit: deps.dailyMessageLimit, used: usageBefore.used, date },
    );
  }

  const availableProducts = await loadAvailableProducts();
  const contextProducts = rankProductsForMessage(availableProducts, input.message);
  const storedMessages = existing?.messages ?? [];
  const priorHistory =
    storedMessages.length > 0
      ? storedMessages.slice(-MAX_CONTEXT_MESSAGES).map((message) => ({
          role: message.role,
          content: message.content,
        }))
      : (input.history ?? []).slice(-MAX_CONTEXT_MESSAGES).map((message) => ({
          role: message.role,
          content: message.content,
        }));

  const rawResponse = await deps.chatClient.generate({
    systemInstruction: buildSystemInstruction(contextProducts),
    history: priorHistory,
    message: input.message,
  });

  const parsed = parseAiResponse(rawResponse);
  if (!parsed.reply) {
    throw new AppError(
      502,
      "AI_EMPTY_RESPONSE",
      "The shopping assistant returned an empty answer. Please try again.",
    );
  }

  const productMap = new Map(availableProducts.map((product) => [product.id, product]));
  const productIds: string[] = [];
  for (const id of parsed.productIds) {
    if (!productMap.has(id) || productIds.includes(id)) continue;
    productIds.push(id);
    if (productIds.length >= MAX_RECOMMENDED_PRODUCTS) break;
  }
  const products = productIds
    .map((id) => productMap.get(id))
    .filter((product): product is AiProductCard => Boolean(product));
  const reply = parsed.reply.slice(0, 4000);
  const productObjectIds = productIds
    .map((id) => productMap.get(id))
    .filter((product): product is AiProductCard => Boolean(product))
    .map((product) => product.id);

  // Persist valid product ObjectIds only after a successful grounded response.
  const productRefs = productObjectIds.map((id) => new Types.ObjectId(id));

  const conversation =
    existing ??
    new AiConversationModel({
      user: userId,
      messages: [],
      dailyMessageDate: "",
      dailyMessageCount: 0,
    });

  const now = new Date();
  if (conversation.dailyMessageDate !== date) {
    conversation.dailyMessageDate = date;
    conversation.dailyMessageCount = 0;
  }
  conversation.dailyMessageCount += 1;
  conversation.messages.push(
    { role: "user", content: input.message, productIds: [], createdAt: now },
    { role: "assistant", content: reply, productIds: productRefs, createdAt: now },
  );
  if (conversation.messages.length > MAX_STORED_MESSAGES) {
    conversation.messages = conversation.messages.slice(-MAX_STORED_MESSAGES);
  }
  await conversation.save();

  return {
    reply,
    productIds,
    products,
    usage: computeUsage(conversation, deps.dailyMessageLimit, date),
  };
}

