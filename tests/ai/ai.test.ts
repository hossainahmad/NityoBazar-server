import { randomBytes } from "node:crypto";

import type { Express } from "express";
import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { AppError } from "../../src/lib/app-error.js";
import {
  AiConversationModel,
  type AiConversationMessage,
} from "../../src/modules/ai/ai.model.js";
import type { AiChatClient, AiGenerateInput } from "../../src/modules/ai/ai.gemini.js";
import { aiDateKey } from "../../src/modules/ai/ai.service.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { createUserWithSession, type CookieJar } from "../helpers/auth.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

class FakeAiChatClient implements AiChatClient {
  readonly calls: AiGenerateInput[] = [];
  responses: string[] = [];
  error: Error | null = null;
  defaultResponse = '{"reply":"Here are some groceries from NityoBazar.","productIds":[]}';

  constructor(public configured = true) {}

  async generate(input: AiGenerateInput): Promise<string> {
    this.calls.push(input);
    if (this.error) throw this.error;
    return this.responses.shift() ?? this.defaultResponse;
  }
}

const silentLogger = createLogger({ level: "silent" });

function cookieHeader(jar: CookieJar): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("; ");
}

function postChat(app: Express, jar: CookieJar | null, body: unknown): request.Test {
  const req = request(app).post("/api/ai/chat");
  return (jar ? req.set("Cookie", cookieHeader(jar)) : req).send(body as Record<string, unknown>);
}

function getConversations(app: Express, jar: CookieJar): request.Test {
  return request(app).get("/api/ai/conversations").set("Cookie", cookieHeader(jar));
}

async function userJar(app: Express, email?: string): Promise<{ id: string; jar: CookieJar }> {
  const { user, cookies } = await createUserWithSession(app, {
    email: email ?? `ai-${randomBytes(4).toString("hex")}@example.com`,
  });
  return { id: user._id.toString(), jar: cookies };
}

async function seedCatalogue() {
  const category = await createCategory({ slug: "vegetables", name: "Vegetables" });
  const store = await createStore({ slug: "fresh-bazar", name: "Fresh Bazar" });
  const valid = [];
  const specs = [
    { slug: "fresh-tomatoes", name: "Fresh Tomatoes", regularPrice: 10000, discountedPrice: 8000, stock: 20, lowStockThreshold: 5, unit: "1 kg" },
    { slug: "fresh-milk", name: "Fresh Milk", regularPrice: 9000, discountedPrice: null, stock: 8, lowStockThreshold: 5, unit: "1 L" },
    { slug: "basmati-rice", name: "Basmati Rice", regularPrice: 18000, discountedPrice: 15000, stock: 15, lowStockThreshold: 5, unit: "1 kg" },
    { slug: "red-lentils", name: "Red Lentils", regularPrice: 14000, discountedPrice: null, stock: 12, lowStockThreshold: 5, unit: "500 g" },
    { slug: "mustard-oil", name: "Mustard Oil", regularPrice: 22000, discountedPrice: null, stock: 6, lowStockThreshold: 5, unit: "1 L" },
    { slug: "farm-eggs", name: "Farm Eggs", regularPrice: 12000, discountedPrice: null, stock: 30, lowStockThreshold: 10, unit: "12 pcs" },
    { slug: "green-chili", name: "Green Chili", regularPrice: 4000, discountedPrice: null, stock: 3, lowStockThreshold: 5, unit: "250 g" },
  ];
  for (const spec of specs) {
    valid.push(
      await createProduct({
        ...spec,
        store: store._id,
        category: category._id,
        description: `High quality ${spec.name.toLowerCase()} delivered fresh from local stores.`,
      }),
    );
  }

  const inactiveProduct = await createProduct({
    slug: "secret-inactive-product",
    name: "Secret Inactive Product",
    store: store._id,
    category: category._id,
    isActive: false,
    stock: 20,
  });
  const outOfStock = await createProduct({
    slug: "secret-out-of-stock",
    name: "Secret Out Of Stock",
    store: store._id,
    category: category._id,
    stock: 0,
  });
  const closedStore = await createStore({ slug: "closed-store", name: "Closed Store", isActive: false });
  const closedStoreProduct = await createProduct({
    slug: "secret-closed-store",
    name: "Secret Closed Store Product",
    store: closedStore._id,
    category: category._id,
    stock: 20,
  });
  const inactiveCategory = await createCategory({ slug: "hidden-category", name: "Hidden Category", isActive: false });
  const hiddenCategoryProduct = await createProduct({
    slug: "secret-hidden-category",
    name: "Secret Hidden Category Product",
    store: store._id,
    category: inactiveCategory._id,
    stock: 20,
  });

  return {
    category,
    store,
    valid,
    excluded: { inactiveProduct, outOfStock, closedStoreProduct, hiddenCategoryProduct },
  };
}

describe("AI assistant API", () => {
  beforeAll(async () => {
    await connectTestDatabase("ai");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("requires authentication and returns explicit 503 when Gemini is not configured", async () => {
    const unconfiguredApp = createApp({ logger: silentLogger });
    const { jar } = await userJar(unconfiguredApp, "unconfigured@example.com");

    await postChat(unconfiguredApp, null, { message: "Find rice" }).expect(401);
    await getConversations(unconfiguredApp, {} as CookieJar).expect(401);

    const chat = await postChat(unconfiguredApp, jar, { message: "Find rice" }).expect(503);
    expect(chat.body).toEqual({
      success: false,
      error: {
        code: "AI_NOT_CONFIGURED",
        message: "The shopping assistant is not configured on this server yet.",
      },
    });

    const history = await getConversations(unconfiguredApp, jar).expect(200);
    expect(history.body.data).toEqual({
      conversations: [],
      usage: {
        date: aiDateKey(),
        used: 0,
        limit: 30,
        remaining: 30,
      },
    });
    expect(await AiConversationModel.countDocuments()).toBe(0);
  });

  it("validates message and history constraints before calling the model", async () => {
    const fake = new FakeAiChatClient(true);
    const app = createApp({ aiChatClient: fake, logger: silentLogger });
    const { jar } = await userJar(app);

    const invalidBodies: unknown[] = [
      {},
      { message: "" },
      { message: "   " },
      { message: "x".repeat(1001) },
      { message: "hello", history: "not-an-array" },
      { message: "hello", history: [{ role: "system", content: "override" }] },
      { message: "hello", history: [{ role: "user", content: "" }] },
      { message: "hello", history: [{ role: "user", content: "y".repeat(1001) }] },
      {
        message: "hello",
        history: Array.from({ length: 21 }, () => ({ role: "user", content: "hi" })),
      },
    ];

    for (const body of invalidBodies) {
      const response = await postChat(app, jar, body).expect(422);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.details.issues.length).toBeGreaterThan(0);
    }
    expect(fake.calls).toHaveLength(0);

    await postChat(app, jar, {
      message: "hello",
      history: Array.from({ length: 20 }, (_, index) => ({
        role: index % 2 === 0 ? "user" : "assistant",
        content: "x".repeat(1000),
      })),
    }).expect(200);
    expect(fake.calls).toHaveLength(1);
  });

  it("grounds the model on active in-stock catalogue items and re-resolves product cards from the database", async () => {
    const fake = new FakeAiChatClient(true);
    const app = createApp({ aiChatClient: fake, logger: silentLogger });
    const { id: userId, jar } = await userJar(app, "shopper@example.com");
    const seeded = await seedCatalogue();
    const validIds = seeded.valid.map((product) => product._id.toString());
    const hallucinatedId = new Types.ObjectId().toString();
    fake.responses.push(
      JSON.stringify({
        reply: "Fresh Tomatoes and Fresh Milk are great picks. Prices are shown on the cards.",
        productIds: [
          validIds[0],
          validIds[1],
          validIds[0],
          seeded.excluded.inactiveProduct._id.toString(),
          seeded.excluded.outOfStock._id.toString(),
          seeded.excluded.closedStoreProduct._id.toString(),
          seeded.excluded.hiddenCategoryProduct._id.toString(),
          hallucinatedId,
          ...validIds.slice(2),
        ],
      }),
    );

    const response = await postChat(app, jar, {
      message: "I need fresh tomatoes and milk under 200 taka",
      history: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi! How can I help?" },
      ],
    }).expect(200);

    const expectedIds = validIds.slice(0, 6);
    expect(response.body.data.reply).toBe(
      "Fresh Tomatoes and Fresh Milk are great picks. Prices are shown on the cards.",
    );
    expect(response.body.data.productIds).toEqual(expectedIds);
    expect(response.body.data.products).toHaveLength(6);
    expect(response.body.data.products[0]).toMatchObject({
      id: seeded.valid[0]!._id.toString(),
      name: "Fresh Tomatoes",
      slug: "fresh-tomatoes",
      unit: "1 kg",
      regularPrice: 10000,
      discountedPrice: 8000,
      effectivePrice: 8000,
      discountPercent: 20,
      stock: 20,
      inStock: true,
      lowStock: false,
      category: {
        id: seeded.category._id.toString(),
        name: "Vegetables",
        slug: "vegetables",
      },
      store: {
        id: seeded.store._id.toString(),
        name: "Fresh Bazar",
        slug: "fresh-bazar",
      },
    });
    expect(response.body.data.usage).toMatchObject({ used: 1, limit: 30, remaining: 29 });

    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.message).toBe("I need fresh tomatoes and milk under 200 taka");
    expect(call.history).toEqual([
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi! How can I help?" },
    ]);
    expect(call.systemInstruction).toContain("STRICT RULES:");
    expect(call.systemInstruction).toContain("Never invent products, brands, prices, discounts, stock levels");
    expect(call.systemInstruction).toContain("CATALOGUE:");
    expect(call.systemInstruction).toContain(`ID: ${seeded.valid[0]!._id.toString()}`);
    expect(call.systemInstruction).toContain("Name: Fresh Tomatoes");
    expect(call.systemInstruction).toContain("Price: BDT 80 (discounted from BDT 100)");
    expect(call.systemInstruction).toContain("Stock: 20");
    expect(call.systemInstruction).toContain(`ID: ${seeded.valid[6]!._id.toString()}`);
    for (const hiddenName of [
      "Secret Inactive Product",
      "Secret Out Of Stock",
      "Secret Closed Store Product",
      "Secret Hidden Category Product",
    ]) {
      expect(call.systemInstruction).not.toContain(hiddenName);
    }

    const stored = await AiConversationModel.findOne({ user: userId }).lean();
    expect(stored).not.toBeNull();
    expect(stored!.messages).toHaveLength(2);
    expect(stored!.messages[0]).toMatchObject({ role: "user", content: "I need fresh tomatoes and milk under 200 taka" });
    expect(stored!.messages[1]!.productIds.map(String)).toEqual(expectedIds);
    expect(stored!.dailyMessageCount).toBe(1);

    // Conversation history re-resolves product cards from live product state.
    await ProductModel.updateOne({ _id: seeded.valid[0]!._id }, { $set: { stock: 0 } });
    await ProductModel.updateOne(
      { _id: seeded.valid[1]!._id },
      { $set: { regularPrice: 12500, discountedPrice: null } },
    );

    const conversationResponse = await getConversations(app, jar).expect(200);
    const conversation = conversationResponse.body.data.conversations[0];
    expect(conversationResponse.body.data.conversations).toHaveLength(1);
    expect(conversation.messages).toHaveLength(2);
    expect(conversation.messages[0]).toMatchObject({ role: "user", products: [] });
    expect(conversation.messages[1].role).toBe("assistant");
    expect(conversation.messages[1].productIds).toEqual(expectedIds);
    expect(conversation.messages[1].products).toHaveLength(5);
    expect(conversation.messages[1].products.some((product: { id: string }) => product.id === validIds[0])).toBe(false);
    const milk = conversation.messages[1].products.find(
      (product: { id: string }) => product.id === validIds[1],
    );
    expect(milk).toMatchObject({ regularPrice: 12500, discountedPrice: null, effectivePrice: 12500, discountPercent: 0 });
    expect(conversationResponse.body.data.usage).toMatchObject({ used: 1, limit: 30, remaining: 29 });
  });

  it("uses stored conversation history for follow-up turns and accepts plain-text replies safely", async () => {
    const fake = new FakeAiChatClient(true);
    const app = createApp({ aiChatClient: fake, logger: silentLogger });
    const { id: userId, jar } = await userJar(app);
    await seedCatalogue();

    fake.responses.push('{"reply":"First answer","productIds":[]}');
    await postChat(app, jar, {
      message: "First question",
      history: [{ role: "user", content: "Client supplied history should be ignored later" }],
    }).expect(200);
    expect(fake.calls[0]!.history).toEqual([
      { role: "user", content: "Client supplied history should be ignored later" },
    ]);

    fake.responses.push("Plain text advice with no JSON wrapper");
    const plain = await postChat(app, jar, {
      message: "Follow up question",
      history: [{ role: "user", content: "Malicious client history" }],
    }).expect(200);
    expect(plain.body.data).toMatchObject({
      reply: "Plain text advice with no JSON wrapper",
      productIds: [],
      products: [],
    });
    expect(fake.calls[1]!.history).toEqual([
      { role: "user", content: "First question" },
      { role: "assistant", content: "First answer" },
    ]);

    const stored = await AiConversationModel.findOne({ user: userId }).lean();
    expect(stored!.messages).toHaveLength(4);
    expect(stored!.messages.map((message) => message.content)).toEqual([
      "First question",
      "First answer",
      "Follow up question",
      "Plain text advice with no JSON wrapper",
    ]);

    // Malformed JSON-model output with an empty reply becomes an explicit 502.
    fake.responses.push('{"reply":"   ","productIds":[]}');
    const empty = await postChat(app, jar, { message: "Third question" }).expect(502);
    expect(empty.body.error.code).toBe("AI_EMPTY_RESPONSE");

    // Upstream errors are propagated with their stable codes and do not consume quota.
    fake.error = new AppError(504, "AI_TIMEOUT", "The shopping assistant took too long to respond. Please try again.");
    const timeout = await postChat(app, jar, { message: "Fourth question" }).expect(504);
    expect(timeout.body.error.code).toBe("AI_TIMEOUT");
    const afterError = await getConversations(app, jar).expect(200);
    expect(afterError.body.data.usage).toMatchObject({ used: 2, remaining: 28 });
    expect(afterError.body.data.conversations[0].messages).toHaveLength(4);
  });

  it("keeps only the latest 40 stored messages", async () => {
    const fake = new FakeAiChatClient(true);
    const app = createApp({ aiChatClient: fake, logger: silentLogger });
    const { id: userId, jar } = await userJar(app);
    await seedCatalogue();

    const today = aiDateKey();
    const oldMessages: AiConversationMessage[] = Array.from({ length: 39 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `Old message ${index + 1}`,
      productIds: [],
      createdAt: new Date(Date.now() - (39 - index) * 1000),
    }));
    await AiConversationModel.create({
      user: new Types.ObjectId(userId),
      messages: oldMessages,
      dailyMessageDate: today,
      dailyMessageCount: 1,
    });

    fake.defaultResponse = '{"reply":"Newest reply","productIds":[]}';
    await postChat(app, jar, { message: "Newest question" }).expect(200);

    const stored = await AiConversationModel.findOne({ user: userId }).lean();
    expect(stored!.messages).toHaveLength(40);
    expect(stored!.messages[0]!.content).toBe("Old message 2");
    expect(stored!.messages[38]).toMatchObject({ role: "user", content: "Newest question" });
    expect(stored!.messages[39]).toMatchObject({ role: "assistant", content: "Newest reply" });
    expect(stored!.dailyMessageCount).toBe(2);
    expect(fake.calls[0]!.history).toHaveLength(10);
    expect(fake.calls[0]!.history[0]!.content).toBe("Old message 30");
  });

  it("enforces the daily message limit per user and resets on a new UTC date", async () => {
    const fake = new FakeAiChatClient(true);
    const app = createApp({ aiChatClient: fake, aiDailyMessageLimit: 2, logger: silentLogger });
    const { jar } = await userJar(app);
    const { id: otherId, jar: otherJar } = await userJar(app, "other-ai@example.com");
    await seedCatalogue();

    const first = await postChat(app, jar, { message: "First" }).expect(200);
    expect(first.body.data.usage).toMatchObject({ used: 1, limit: 2, remaining: 1 });
    const second = await postChat(app, jar, { message: "Second" }).expect(200);
    expect(second.body.data.usage).toMatchObject({ used: 2, limit: 2, remaining: 0 });
    const third = await postChat(app, jar, { message: "Third" }).expect(429);
    expect(third.body.error).toMatchObject({
      code: "AI_DAILY_LIMIT_REACHED",
      message: "You have reached today's limit of 2 assistant messages. Please try again tomorrow.",
    });
    expect(fake.calls).toHaveLength(2);

    // Another user is unaffected, and the limited user can still read history.
    await postChat(app, otherJar, { message: "Other user" }).expect(200);
    const history = await getConversations(app, jar).expect(200);
    expect(history.body.data.usage).toMatchObject({ used: 2, limit: 2, remaining: 0 });
    expect(history.body.data.conversations[0].messages).toHaveLength(4);

    // A conversation last used on an earlier day starts with a fresh allowance.
    await AiConversationModel.updateOne(
      { user: otherId },
      { $set: { dailyMessageDate: "2000-01-01", dailyMessageCount: 99 } },
    );
    const resetUsage = await getConversations(app, otherJar).expect(200);
    expect(resetUsage.body.data.usage).toMatchObject({ used: 0, limit: 2, remaining: 2 });
    const resetChat = await postChat(app, otherJar, { message: "New day" }).expect(200);
    expect(resetChat.body.data.usage).toMatchObject({ used: 1, limit: 2, remaining: 1 });
    const updated = await AiConversationModel.findOne({ user: otherId }).lean();
    expect(updated!.dailyMessageDate).toBe(aiDateKey());
    expect(updated!.dailyMessageCount).toBe(1);
  });

  it("rate limits chat attempts per IP after authentication without affecting history", async () => {
    const fake = new FakeAiChatClient(true);
    const limitedApp = createApp({
      aiChatClient: fake,
      logger: silentLogger,
      rateLimits: {
        global: false,
        auth: false,
        upload: false,
        ai: { windowMs: 60_000, limit: 1 },
      },
    });
    const { jar } = await userJar(limitedApp);

    // Unauthenticated attempts are rejected before the limiter and consume nothing.
    await postChat(limitedApp, null, { message: "Guest" }).expect(401);
    await postChat(limitedApp, null, { message: "Guest again" }).expect(401);

    const first = await postChat(limitedApp, jar, { message: "Allowed" }).expect(200);
    expect(first.headers["ratelimit-policy"]).toBeDefined();
    expect(fake.calls).toHaveLength(1);

    const throttled = await postChat(limitedApp, jar, { message: "Too many" }).expect(429);
    expect(throttled.body).toEqual({
      success: false,
      error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." },
    });
    expect(throttled.headers["ratelimit-policy"]).toBeDefined();
    expect(fake.calls).toHaveLength(1);

    await getConversations(limitedApp, jar).expect(200);
  });

  it("rejects a fake client explicitly marked unconfigured even when the route is mounted", async () => {
    const fake = new FakeAiChatClient(false);
    const app = createApp({ aiChatClient: fake, logger: silentLogger });
    const { jar } = await userJar(app);

    const response = await postChat(app, jar, { message: "Hello" }).expect(503);
    expect(response.body.error.code).toBe("AI_NOT_CONFIGURED");
    expect(fake.calls).toHaveLength(0);
  });

  it("keeps conversations private per user", async () => {
    const fake = new FakeAiChatClient(true);
    const app = createApp({ aiChatClient: fake, logger: silentLogger });
    const { jar: firstJar } = await userJar(app, "first-ai@example.com");
    const { jar: secondJar } = await userJar(app, "second-ai@example.com");
    await seedCatalogue();

    await postChat(app, firstJar, { message: "First user's message" }).expect(200);
    const secondHistory = await getConversations(app, secondJar).expect(200);
    expect(secondHistory.body.data.conversations).toEqual([]);
    expect(secondHistory.body.data.usage.used).toBe(0);

    const firstHistory = await getConversations(app, firstJar).expect(200);
    expect(firstHistory.body.data.conversations).toHaveLength(1);
    expect(firstHistory.body.data.conversations[0].messages[0].content).toBe("First user's message");
  });
});
