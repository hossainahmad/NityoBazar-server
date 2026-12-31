import { randomBytes } from "node:crypto";

import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { OrderModel } from "../../src/modules/orders/order.model.js";
import { PaymentModel } from "../../src/modules/payments/payment.model.js";
import { TransactionModel } from "../../src/modules/payments/transaction.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { createUserWithSession, type CookieJar } from "../helpers/auth.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import {
  FakeStripeGateway,
  addToCart,
  authGet,
  authPost,
  defaultDeliveryAddress,
} from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const stripeGateway = new FakeStripeGateway(true);
const app = createApp({ stripeGateway });
const unconfiguredApp = createApp({ stripeGateway: new FakeStripeGateway(false) });

interface PaymentFixtures {
  productId: string;
  storeId: string;
  jar: CookieJar;
}

async function seedPayments(
  activeApp: Express = app,
  email = `payments-${randomBytes(3).toString("hex")}@example.com`,
): Promise<PaymentFixtures> {
  const suffix = randomBytes(3).toString("hex");
  const category = await createCategory({ slug: `vegetables-${suffix}`, name: "Vegetables" });
  const store = await createStore({ slug: `alpha-store-${suffix}`, name: "Alpha Store" });
  const product = await createProduct({
    slug: `tomatoes-${suffix}`,
    name: "Fresh Tomatoes",
    store: store._id,
    category: category._id,
    regularPrice: 10000,
    discountedPrice: 8000,
    stock: 20,
    unit: "1 kg",
  });
  const { cookies: jar } = await createUserWithSession(activeApp, { email });
  return { productId: product._id.toString(), storeId: store._id.toString(), jar };
}

async function placeOnline(
  fixtures: PaymentFixtures,
  activeApp: Express = app,
): Promise<{ paymentNumber: string; checkoutGroup: string }> {
  await addToCart(activeApp, fixtures.jar, fixtures.productId, 2);
  const response = await authPost(activeApp, fixtures.jar, "/api/orders", {
    paymentMethod: "stripe",
    deliveryAddress: defaultDeliveryAddress(),
  }).expect(201);
  return {
    paymentNumber: response.body.data.payment.paymentNumber as string,
    checkoutGroup: response.body.data.payment.checkoutGroup as string,
  };
}

function setWebhook(input: {
  type: string;
  paymentNumber: string;
  sessionId?: string;
  paymentStatus?: string;
  amountTotal?: number;
  currency?: string;
}): void {
  stripeGateway.webhookEvent = {
    type: input.type,
    session: {
      id: input.sessionId ?? "cs_test_1",
      paymentNumber: input.paymentNumber,
      paymentStatus: input.paymentStatus ?? "paid",
      amountTotal: input.amountTotal ?? 22000,
      currency: input.currency ?? "bdt",
      paymentIntentId: "pi_test_1",
    },
  };
}

function sendWebhook(signature = "stripe-signature-test") {
  return request(app)
    .post("/api/payments/stripe/webhook")
    .set("Content-Type", "application/json")
    .set("stripe-signature", signature)
    .send("{}");
}

describe("Stripe payments", () => {
  beforeAll(async () => {
    await connectTestDatabase("payments");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    stripeGateway.checkoutCalls.length = 0;
    stripeGateway.expiredSessionIds.length = 0;
    stripeGateway.webhookCalls.length = 0;
    stripeGateway.webhookEvent = null;
    stripeGateway.checkoutError = null;
    stripeGateway.checkoutUrl = "https://checkout.stripe.com/c/pay/cs_test_checkout";
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("creates a Stripe Checkout session and settles only from its verified webhook", async () => {
    const fixtures = await seedPayments();
    const { paymentNumber, checkoutGroup } = await placeOnline(fixtures);
    const payment = await PaymentModel.findOne({ paymentNumber }).lean();

    expect(payment).toMatchObject({
      method: "stripe",
      provider: "stripe",
      amount: 22000,
      status: "pending",
      checkoutSessionId: "cs_test_1",
    });
    expect(stripeGateway.checkoutCalls[0]).toMatchObject({
      paymentNumber,
      amount: 22000,
      successUrl: `http://localhost:3000/checkout/payment/success?payment=${paymentNumber}&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `http://localhost:3000/checkout/payment/cancel?payment=${paymentNumber}`,
    });
    expect(await ProductModel.findById(fixtures.productId).then((product) => product?.stock)).toBe(18);

    setWebhook({ type: "checkout.session.completed", paymentNumber });
    await sendWebhook().expect(200);
    expect(await PaymentModel.findOne({ paymentNumber }).lean()).toMatchObject({
      status: "paid",
      providerRef: "pi_test_1",
      validationId: "cs_test_1",
    });
    expect(await OrderModel.findOne({ checkoutGroup }).then((order) => order?.paymentStatus)).toBe("paid");
    expect(await TransactionModel.countDocuments({ transactionId: `${paymentNumber}-SUCCESS` })).toBe(1);

    await sendWebhook().expect(200);
    expect(await TransactionModel.countDocuments({ transactionId: `${paymentNumber}-SUCCESS` })).toBe(1);
  });

  it("rejects invalid signatures and mismatched totals without settling the payment", async () => {
    const fixtures = await seedPayments();
    const { paymentNumber } = await placeOnline(fixtures);

    setWebhook({ type: "checkout.session.completed", paymentNumber, amountTotal: 21999 });
    await sendWebhook("invalid").expect(400);
    const mismatch = await sendWebhook().expect(400);

    expect(mismatch.body.error.code).toBe("PAYMENT_VALIDATION_MISMATCH");
    expect(await PaymentModel.findOne({ paymentNumber }).then((payment) => payment?.status)).toBe("pending");
    expect(await OrderModel.findOne({}).then((order) => order?.paymentStatus)).toBe("unpaid");
    expect(await TransactionModel.countDocuments({ status: "success" })).toBe(0);
  });

  it("requires authentication and ownership for payment status and retry APIs", async () => {
    const fixtures = await seedPayments();
    const { paymentNumber } = await placeOnline(fixtures);

    await request(app).get(`/api/payments/${paymentNumber}/status`).expect(401);
    const { cookies: otherJar } = await createUserWithSession(app, { email: "other-pay@example.com" });
    await authGet(app, otherJar, `/api/payments/${paymentNumber}/status`).expect(404);
    expect((await authGet(app, fixtures.jar, `/api/payments/${paymentNumber}/status`).expect(200))
      .body.data.payment).toMatchObject({
      paymentNumber,
      method: "stripe",
      provider: "stripe",
      status: "pending",
    });

    const unavailable = await authPost(unconfiguredApp, fixtures.jar, "/api/payments/init", {
      paymentNumber,
    }).expect(503);
    expect(unavailable.body.error.code).toBe("PAYMENT_NOT_CONFIGURED");
    await authPost(app, otherJar, "/api/payments/init", { paymentNumber }).expect(404);
  });

  it("expires the old Checkout session before retry and ignores its late webhook", async () => {
    const fixtures = await seedPayments();
    const { paymentNumber } = await placeOnline(fixtures);

    await authPost(app, fixtures.jar, "/api/payments/init", { paymentNumber }).expect(200);
    expect(stripeGateway.expiredSessionIds).toEqual(["cs_test_1"]);
    expect(await PaymentModel.findOne({ paymentNumber }).then((payment) => payment?.checkoutSessionId))
      .toBe("cs_test_2");

    setWebhook({ type: "checkout.session.completed", paymentNumber, sessionId: "cs_test_1" });
    await sendWebhook().expect(200);
    expect(await PaymentModel.findOne({ paymentNumber }).then((payment) => payment?.status)).toBe("pending");
  });

  it("marks expired Checkout sessions cancelled and restores reserved inventory once", async () => {
    const fixtures = await seedPayments();
    const { paymentNumber } = await placeOnline(fixtures);

    setWebhook({
      type: "checkout.session.expired",
      paymentNumber,
      paymentStatus: "unpaid",
    });
    await sendWebhook().expect(200);
    await sendWebhook().expect(200);

    expect(await PaymentModel.findOne({ paymentNumber }).then((payment) => payment?.status)).toBe("cancelled");
    expect(await OrderModel.findOne({}).then((order) => order?.status)).toBe("cancelled");
    expect(await ProductModel.findById(fixtures.productId).then((product) => product?.stock)).toBe(20);
    expect(await TransactionModel.countDocuments({ status: "cancelled" })).toBe(1);
  });
});
