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
  FakeSslCommerzGateway,
  FakeStripeGateway,
  addToCart,
  authGet,
  authPost,
  defaultDeliveryAddress,
  validGatewayValidation,
} from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const gateway = new FakeSslCommerzGateway(true);
const stripeGateway = new FakeStripeGateway(true);
const app = createApp({ sslCommerzGateway: gateway, stripeGateway });
const unconfiguredGateway = new FakeSslCommerzGateway(false);
const unconfiguredApp = createApp({ sslCommerzGateway: unconfiguredGateway });

interface PaymentFixtures {
  productId: string;
  storeId: string;
  userId: string;
  jar: CookieJar;
}

async function seedPayments(
  activeApp: Express = app,
  email = "payments@example.com",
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
  const { user, cookies: jar } = await createUserWithSession(activeApp, { email });
  return { productId: product._id.toString(), storeId: store._id.toString(), userId: user._id.toString(), jar };
}

interface PlacedOnline {
  orders: Array<Record<string, unknown>>;
  payment: {
    id: string;
    paymentNumber: string;
    checkoutGroup: string;
    amount: number;
    status: string;
    [key: string]: unknown;
  };
  paymentUrl: string | null;
}

async function placeOnline(
  activeApp: Express,
  jar: CookieJar,
  productId: string,
  quantity = 2,
): Promise<PlacedOnline> {
  await addToCart(activeApp, jar, productId, quantity);
  const response = await authPost(activeApp, jar, "/api/orders", {
    paymentMethod: "sslcommerz",
    deliveryAddress: defaultDeliveryAddress(),
  }).expect(201);
  return response.body.data as PlacedOnline;
}

function registerValidation(
  valId: string,
  paymentNumber: string,
  amount: number,
  overrides: Partial<ReturnType<typeof validGatewayValidation>> = {},
): void {
  gateway.validations.set(valId, {
    ...validGatewayValidation({ paymentNumber, amount, valId }),
    ...overrides,
  });
}

function expectPaymentCleared(activeApp: Express, jar: CookieJar): request.Test {
  return authGet(activeApp, jar, "/api/cart");
}

describe("online payments", () => {
  beforeAll(async () => {
    await connectTestDatabase("payments");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    gateway.initCalls.length = 0;
    gateway.validateCalls.length = 0;
    gateway.validations.clear();
    gateway.initError = null;
    gateway.validateError = null;
    gateway.redirectUrl = "https://sandbox.sslcommerz.com/gwprocess/v4/redirect/session-test";
    stripeGateway.checkoutCalls.length = 0;
    stripeGateway.expiredSessionIds.length = 0;
    stripeGateway.webhookCalls.length = 0;
    stripeGateway.webhookEvent = null;
    stripeGateway.checkoutUrl = "https://checkout.stripe.com/c/pay/cs_test_checkout";
    unconfiguredGateway.initCalls.length = 0;
    unconfiguredGateway.initError = null;
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("payment status API", () => {
    it("requires authentication and ownership, and validates the payment number", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;

      await request(app).get(`/api/payments/${paymentNumber}/status`).expect(401);

      const { cookies: otherJar } = await createUserWithSession(app, { email: "other-pay@example.com" });
      const other = await authGet(app, otherJar, `/api/payments/${paymentNumber}/status`).expect(404);
      expect(other.body.error.code).toBe("PAYMENT_NOT_FOUND");

      const owner = await authGet(app, fixtures.jar, `/api/payments/${paymentNumber}/status`).expect(200);
      expect(owner.body.data.payment).toMatchObject({
        id: placed.payment.id,
        paymentNumber,
        checkoutGroup: placed.payment.checkoutGroup,
        method: "sslcommerz",
        provider: "sslcommerz",
        amount: 22000,
        status: "pending",
        providerRef: null,
        validationId: null,
        paidAt: null,
        failureReason: null,
      });
      expect(owner.body.data.orders).toHaveLength(1);
      expect(owner.body.data.orders[0]).toMatchObject({
        id: placed.orders[0]?.id,
        store: { id: fixtures.storeId, name: "Alpha Store" },
        total: 22000,
        paymentStatus: "unpaid",
        status: "pending",
      });
      expect(JSON.stringify(owner.body)).not.toContain("passwordHash");

      const invalid = await authGet(app, fixtures.jar, "/api/payments/ab/status").expect(422);
      expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
      const invalidChars = await authGet(app, fixtures.jar, "/api/payments/PAY%21BAD/status").expect(422);
      expect(invalidChars.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("POST /api/payments/init", () => {
    it("re-initializes a pending online payment for its owner", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      gateway.redirectUrl = "https://sandbox.sslcommerz.com/gwprocess/v4/redirect/retry-1";
      gateway.initCalls.length = 0;

      const response = await authPost(app, fixtures.jar, "/api/payments/init", { paymentNumber }).expect(200);

      expect(response.body.data.payment).toMatchObject({
        paymentNumber,
        status: "pending",
        amount: 22000,
      });
      expect(response.body.data.paymentUrl).toBe(
        "https://sandbox.sslcommerz.com/gwprocess/v4/redirect/retry-1",
      );
      expect(gateway.initCalls).toHaveLength(1);
      expect(gateway.initCalls[0]).toMatchObject({
        paymentNumber,
        amount: 22000,
        successUrl: `http://localhost:4000/api/payments/sslcommerz/redirect/success?payment=${paymentNumber}`,
      });

      // The payment remains pending and stock remains reserved until a callback settles it.
      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("pending");
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(18);
    });

    it("guards access, configuration and payment state", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;

      await request(app).post("/api/payments/init").send({ paymentNumber }).expect(401);

      const { cookies: managerJar } = await createUserWithSession(app, {
        email: "manager-pay@example.com",
        role: "manager",
      });
      const forbidden = await authPost(app, managerJar, "/api/payments/init", { paymentNumber }).expect(403);
      expect(forbidden.body.error.code).toBe("FORBIDDEN");

      const { cookies: otherJar } = await createUserWithSession(app, { email: "other-init@example.com" });
      const other = await authPost(app, otherJar, "/api/payments/init", { paymentNumber }).expect(404);
      expect(other.body.error.code).toBe("PAYMENT_NOT_FOUND");

      const unconfigured = await authPost(
        unconfiguredApp,
        fixtures.jar,
        "/api/payments/init",
        { paymentNumber },
      ).expect(503);
      expect(unconfigured.body.error.code).toBe("PAYMENT_NOT_CONFIGURED");

      await authPost(app, fixtures.jar, "/api/payments/init", { paymentNumber: "bad!" }).expect(422);
      await authPost(app, fixtures.jar, "/api/payments/init", {}).expect(422);

      // COD payments cannot be initialized online.
      const codFixtures = await seedPayments(app, "cod-user@example.com");
      await addToCart(app, codFixtures.jar, codFixtures.productId, 1);
      const cod = await authPost(app, codFixtures.jar, "/api/orders", {
        paymentMethod: "cod",
        deliveryAddress: defaultDeliveryAddress(),
      }).expect(201);
      const codInit = await authPost(app, codFixtures.jar, "/api/payments/init", {
        paymentNumber: cod.body.data.payment.paymentNumber,
      }).expect(409);
      expect(codInit.body.error.code).toBe("PAYMENT_NOT_RETRYABLE");

      // Settled payments are not retryable.
      registerValidation("VAL-RETRY-PAID", paymentNumber, 22000);
      await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID", val_id: "VAL-RETRY-PAID" })
        .expect(200);
      const paidRetry = await authPost(app, fixtures.jar, "/api/payments/init", {
        paymentNumber,
      }).expect(409);
      expect(paidRetry.body.error.code).toBe("PAYMENT_NOT_RETRYABLE");
    });

    it("returns PAYMENT_INIT_FAILED without releasing stock when the gateway fails", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      gateway.initError = new Error("gateway down");

      const response = await authPost(app, fixtures.jar, "/api/payments/init", { paymentNumber }).expect(502);
      expect(response.body).toEqual({
        success: false,
        error: {
          code: "PAYMENT_INIT_FAILED",
          message: "Could not start the payment. Please try again.",
        },
      });
      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("pending");
      expect((await OrderModel.findOne({}))?.status).toBe("pending");
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(18);
    });
  });

  describe("Stripe Checkout and webhooks", () => {
    it("creates a Checkout session and settles only from its verified webhook", async () => {
      const fixtures = await seedPayments();
      await addToCart(app, fixtures.jar, fixtures.productId, 2);

      const placed = await authPost(app, fixtures.jar, "/api/orders", {
        paymentMethod: "stripe",
        deliveryAddress: defaultDeliveryAddress(),
      }).expect(201);
      const paymentNumber = placed.body.data.payment.paymentNumber as string;
      const payment = await PaymentModel.findOne({ paymentNumber }).lean();

      expect(placed.body.data.payment).toMatchObject({
        method: "stripe",
        provider: "stripe",
        amount: 22000,
        status: "pending",
      });
      expect(placed.body.data.paymentUrl).toBe(stripeGateway.checkoutUrl);
      expect(payment?.checkoutSessionId).toBe("cs_test_1");
      expect(stripeGateway.checkoutCalls[0]).toMatchObject({
        paymentNumber,
        amount: 22000,
        customerEmail: "payments@example.com",
        successUrl: `http://localhost:3000/checkout/payment/success?payment=${paymentNumber}&session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `http://localhost:3000/checkout/payment/cancel?payment=${paymentNumber}`,
      });

      stripeGateway.webhookEvent = {
        type: "checkout.session.completed",
        session: {
          id: "cs_test_1",
          paymentNumber,
          paymentStatus: "paid",
          amountTotal: 22000,
          currency: "bdt",
          paymentIntentId: "pi_test_1",
        },
      };
      const webhookResponse = await request(app)
        .post("/api/payments/stripe/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "stripe-signature-test")
        .send("{}");
      expect(webhookResponse.body).toEqual({
        success: true,
        data: { received: true },
      });

      const settled = await PaymentModel.findOne({ paymentNumber }).lean();
      expect(settled).toMatchObject({
        status: "paid",
        providerRef: "pi_test_1",
        validationId: "cs_test_1",
      });
      expect(await OrderModel.findOne({ checkoutGroup: payment?.checkoutGroup }).then((order) => order?.paymentStatus))
        .toBe("paid");
      expect(await TransactionModel.countDocuments({ transactionId: `${paymentNumber}-SUCCESS` })).toBe(1);
      expect(stripeGateway.webhookCalls).toEqual([
        { payload: "{}", signature: "stripe-signature-test" },
      ]);

      // Replayed signed events are idempotent.
      await request(app)
        .post("/api/payments/stripe/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "stripe-signature-test")
        .send("{}")
        .expect(200);
      expect(await TransactionModel.countDocuments({ transactionId: `${paymentNumber}-SUCCESS` })).toBe(1);
    });

    it("rejects bad signatures and amount mismatches without settling the payment", async () => {
      const fixtures = await seedPayments();
      await addToCart(app, fixtures.jar, fixtures.productId, 2);
      const placed = await authPost(app, fixtures.jar, "/api/orders", {
        paymentMethod: "stripe",
        deliveryAddress: defaultDeliveryAddress(),
      }).expect(201);
      const paymentNumber = placed.body.data.payment.paymentNumber as string;

      stripeGateway.webhookEvent = {
        type: "checkout.session.completed",
        session: {
          id: "cs_test_1",
          paymentNumber,
          paymentStatus: "paid",
          amountTotal: 21999,
          currency: "bdt",
          paymentIntentId: "pi_test_bad",
        },
      };
      await request(app)
        .post("/api/payments/stripe/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "invalid")
        .send("{}")
        .expect(400);
      const mismatch = await request(app)
        .post("/api/payments/stripe/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "stripe-signature-test")
        .send("{}")
        .expect(400);

      expect(mismatch.body.error.code).toBe("PAYMENT_VALIDATION_MISMATCH");
      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("pending");
      expect((await OrderModel.findOne({}))?.paymentStatus).toBe("unpaid");
      expect(await TransactionModel.countDocuments({ status: "success" })).toBe(0);
    });

    it("expires the previous Checkout session before retrying a pending payment", async () => {
      const fixtures = await seedPayments();
      await addToCart(app, fixtures.jar, fixtures.productId, 2);
      const placed = await authPost(app, fixtures.jar, "/api/orders", {
        paymentMethod: "stripe",
        deliveryAddress: defaultDeliveryAddress(),
      }).expect(201);
      const paymentNumber = placed.body.data.payment.paymentNumber as string;

      await authPost(app, fixtures.jar, "/api/payments/init", { paymentNumber }).expect(200);
      expect(stripeGateway.expiredSessionIds).toEqual(["cs_test_1"]);
      expect((await PaymentModel.findOne({ paymentNumber }))?.checkoutSessionId).toBe("cs_test_2");

      stripeGateway.webhookEvent = {
        type: "checkout.session.completed",
        session: {
          id: "cs_test_1",
          paymentNumber,
          paymentStatus: "paid",
          amountTotal: 22000,
          currency: "bdt",
          paymentIntentId: "pi_old",
        },
      };
      await request(app)
        .post("/api/payments/stripe/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "stripe-signature-test")
        .send("{}")
        .expect(200);
      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("pending");

      stripeGateway.webhookEvent = {
        type: "checkout.session.completed",
        session: {
          id: "cs_test_2",
          paymentNumber,
          paymentStatus: "paid",
          amountTotal: 22000,
          currency: "bdt",
          paymentIntentId: "pi_test_2",
        },
      };
      await request(app)
        .post("/api/payments/stripe/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "stripe-signature-test")
        .send("{}")
        .expect(200);
      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("paid");
    });
  });

  describe("SSLCommerz IPN and redirect callbacks", () => {
    it("verifies a valid IPN server-side, marks orders paid and records the ledger once", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      registerValidation("VAL-OK", paymentNumber, 22000, {
        status: "VALID",
        bankTranId: "BANK-TRAN-999",
        raw: { status: "VALID", tran_id: paymentNumber, amount: "220.00", currency: "BDT" },
      });

      const response = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID", val_id: "VAL-OK" })
        .expect(200);

      expect(response.body).toEqual({
        success: true,
        data: { received: true, paymentNumber, status: "paid" },
      });
      expect(gateway.validateCalls).toEqual([{ valId: "VAL-OK" }]);

      const payment = await PaymentModel.findOne({ paymentNumber }).lean();
      expect(payment).toMatchObject({
        status: "paid",
        providerRef: "BANK-TRAN-999",
        validationId: "VAL-OK",
        failureReason: null,
        rawValidated: {
          status: "VALID",
          tran_id: paymentNumber,
          amount: "220.00",
          currency: "BDT",
        },
      });
      expect(payment?.paidAt).toBeInstanceOf(Date);

      const orders = await OrderModel.find({}).lean();
      expect(orders).toHaveLength(1);
      expect(orders[0]).toMatchObject({
        status: "pending",
        paymentStatus: "paid",
        paymentMethod: "sslcommerz",
      });
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(18);
      await expectPaymentCleared(app, fixtures.jar).expect(200);

      const successTransactions = await TransactionModel.find({ status: "success" }).lean();
      expect(successTransactions).toHaveLength(1);
      expect(successTransactions[0]).toMatchObject({
        transactionId: `${paymentNumber}-SUCCESS`,
        amount: 22000,
        method: "sslcommerz",
        providerStatus: "VALID",
        orderNumbers: [orders[0]?.orderNumber],
        rawMeta: { validationId: "VAL-OK", providerRef: "BANK-TRAN-999" },
      });

      // Duplicate IPN is an idempotent no-op and does not re-validate or double-write.
      const duplicate = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID", val_id: "VAL-OK" })
        .expect(200);
      expect(duplicate.body.data).toEqual({ received: true, paymentNumber, status: "paid" });
      expect(gateway.validateCalls).toHaveLength(1);
      expect(await TransactionModel.countDocuments({ status: "success" })).toBe(1);
    });

    it("accepts VALIDATED and allows IPN callbacks from non-browser origins", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      registerValidation("VAL-OK-2", paymentNumber, 22000, { status: "VALIDATED" });

      await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .set("Origin", "https://sandbox.sslcommerz.com")
        .send({ tran_id: paymentNumber, status: "VALIDATED", val_id: "VAL-OK-2" })
        .expect(200);

      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("paid");
      expect((await OrderModel.findOne({}))?.paymentStatus).toBe("paid");
    });

    it.each([
      [
        "an amount mismatch",
        { amount: "219.99" },
      ],
      [
        "a numeric amount mismatch",
        { amount: 219.99 },
      ],
      ["a currency mismatch", { currency: "USD" }],
      ["a missing currency", { currency: null }],
      ["a transaction id mismatch", { tranId: "PAY-SOMEONE-ELSE" }],
      ["a non-valid status", { status: "FAILED" }],
      ["an invalid status", { status: "INVALID_TRANSACTION" }],
    ])("rejects success callbacks with %s without mutating state", async (_label, overrides) => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      const valId = `VAL-BAD-${Math.random().toString(16).slice(2)}`;
      registerValidation(valId, paymentNumber, 22000, overrides);

      const response = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID", val_id: valId })
        .expect(400);

      expect(response.body.error.code).toBe("PAYMENT_VALIDATION_MISMATCH");
      expect(gateway.validateCalls).toHaveLength(1);
      const payment = await PaymentModel.findOne({ paymentNumber }).lean();
      expect(payment).toMatchObject({
        status: "pending",
        providerRef: null,
        validationId: null,
        paidAt: null,
        failureReason: null,
      });
      const order = await OrderModel.findOne({}).lean();
      expect(order).toMatchObject({ status: "pending", paymentStatus: "unpaid" });
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(18);
      expect(await TransactionModel.countDocuments({ status: "success" })).toBe(0);
    });

    it("handles malformed and failed validation callbacks without mutation", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;

      const missingPayment = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ status: "VALID", val_id: "VAL-1" })
        .expect(400);
      expect(missingPayment.body.error.code).toBe("INVALID_PAYMENT_CALLBACK");

      const unknownPayment = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: "PAY-UNKNOWN", status: "VALID", val_id: "VAL-1" })
        .expect(404);
      expect(unknownPayment.body.error.code).toBe("PAYMENT_NOT_FOUND");

      const missingValId = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID" })
        .expect(400);
      expect(missingValId.body.error.code).toBe("INVALID_PAYMENT_CALLBACK");
      expect(gateway.validateCalls).toHaveLength(0);

      gateway.validateError = new Error("validator timed out");
      const validationFailure = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID", val_id: "VAL-ERR" })
        .expect(502);
      expect(validationFailure.body.error.code).toBe("PAYMENT_VALIDATION_FAILED");
      gateway.validateError = null;

      // COD payments are rejected on the online gateway callback route.
      const codFixtures = await seedPayments(app, "cod-callback@example.com");
      await addToCart(app, codFixtures.jar, codFixtures.productId, 1);
      const cod = await authPost(app, codFixtures.jar, "/api/orders", {
        paymentMethod: "cod",
        deliveryAddress: defaultDeliveryAddress(),
      }).expect(201);
      const codCallback = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: cod.body.data.payment.paymentNumber, status: "VALID", val_id: "VAL-COD" })
        .expect(400);
      expect(codCallback.body.error.code).toBe("INVALID_PAYMENT_CALLBACK");

      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("pending");
      expect(
        (await OrderModel.findOne({ checkoutGroup: placed.payment.checkoutGroup }))?.paymentStatus,
      ).toBe("unpaid");
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(18);
    });

    it("settles a verified redirect callback and returns the browser to the result page", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      registerValidation("VAL-REDIRECT", paymentNumber, 22000);

      const response = await request(app)
        .get(
          `/api/payments/sslcommerz/redirect/success?payment=${encodeURIComponent(paymentNumber)}&val_id=VAL-REDIRECT`,
        )
        .expect(302);

      expect(response.headers.location).toBe(
        `http://localhost:3000/checkout/payment/success?payment=${paymentNumber}`,
      );
      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("paid");
      expect((await OrderModel.findOne({}))?.paymentStatus).toBe("paid");

      // Repeating the redirect URL after settlement still lands on success without new writes.
      const repeat = await request(app)
        .get(`/api/payments/sslcommerz/redirect/success?payment=${encodeURIComponent(paymentNumber)}`)
        .expect(302);
      expect(repeat.headers.location).toBe(
        `http://localhost:3000/checkout/payment/success?payment=${paymentNumber}`,
      );
      expect(gateway.validateCalls).toHaveLength(1);
      expect(await TransactionModel.countDocuments({ status: "success" })).toBe(1);
    });

    it("redirects failed verification attempts to the failure page without mutating state", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;

      const missingValId = await request(app)
        .get(`/api/payments/sslcommerz/redirect/success?payment=${encodeURIComponent(paymentNumber)}`)
        .expect(302);
      expect(missingValId.headers.location).toBe(
        `http://localhost:3000/checkout/payment/fail?payment=${paymentNumber}`,
      );

      registerValidation("VAL-REDIRECT-BAD", paymentNumber, 22000, { amount: "1.00" });
      const mismatch = await request(app)
        .get(
          `/api/payments/sslcommerz/redirect/success?payment=${encodeURIComponent(paymentNumber)}&val_id=VAL-REDIRECT-BAD`,
        )
        .expect(302);
      expect(mismatch.headers.location).toBe(
        `http://localhost:3000/checkout/payment/fail?payment=${paymentNumber}`,
      );

      const missingParam = await request(app)
        .get("/api/payments/sslcommerz/redirect/success")
        .expect(302);
      expect(missingParam.headers.location).toBe("http://localhost:3000/checkout/payment/fail");

      const invalidOutcome = await request(app)
        .get(`/api/payments/sslcommerz/redirect/unknown?payment=${encodeURIComponent(paymentNumber)}`)
        .expect(422);
      expect(invalidOutcome.body.error.code).toBe("VALIDATION_ERROR");

      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("pending");
      expect((await OrderModel.findOne({}))?.status).toBe("pending");
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(18);
      expect(await TransactionModel.countDocuments({ status: "success" })).toBe(0);
    });

    it("cancels orders and restores stock once for failed IPN callbacks", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(18);

      const response = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "FAILED" })
        .expect(200);

      expect(response.body).toEqual({
        success: true,
        data: { received: true, paymentNumber, status: "failed" },
      });
      const payment = await PaymentModel.findOne({ paymentNumber }).lean();
      expect(payment).toMatchObject({
        status: "failed",
        failureReason: "Payment failed or was declined.",
      });
      const order = await OrderModel.findOne({}).lean();
      expect(order).toMatchObject({
        status: "cancelled",
        paymentStatus: "failed",
        cancelledBy: null,
        cancelReason: "Payment failed or was declined.",
      });
      expect(order?.statusHistory.at(-1)).toMatchObject({
        status: "cancelled",
        by: null,
        note: "Payment failed or was declined.",
      });
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(20);

      const failedTransactions = await TransactionModel.find({ status: "failed" }).lean();
      expect(failedTransactions).toHaveLength(1);
      expect(failedTransactions[0]).toMatchObject({
        transactionId: `${paymentNumber}-FAILED`,
        providerStatus: "failed",
        rawMeta: { reason: "Payment failed or was declined." },
      });

      // Duplicate failure and late success callbacks do not restore stock again or flip status.
      await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "FAILED" })
        .expect(200);
      const lateSuccess = await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID", val_id: "VAL-LATE" })
        .expect(200);
      expect(lateSuccess.body.data.status).toBe("failed");
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(20);
      expect(await TransactionModel.countDocuments({ status: "failed" })).toBe(1);
      expect(gateway.validateCalls).toHaveLength(0);
    });

    it("cancels orders and restores stock once for cancelled callbacks via POST redirect", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;

      const response = await request(app)
        .post("/api/payments/sslcommerz/redirect/cancel")
        .set("Origin", "https://sandbox.sslcommerz.com")
        .send({ tran_id: paymentNumber, status: "CANCELLED" })
        .expect(302);

      expect(response.headers.location).toBe(
        `http://localhost:3000/checkout/payment/cancel?payment=${paymentNumber}`,
      );
      const payment = await PaymentModel.findOne({ paymentNumber }).lean();
      expect(payment).toMatchObject({
        status: "cancelled",
        failureReason: "Payment was cancelled by the customer.",
      });
      const order = await OrderModel.findOne({}).lean();
      expect(order).toMatchObject({
        status: "cancelled",
        paymentStatus: "failed",
        cancelReason: "Payment was cancelled by the customer.",
      });
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(20);
      const cancelled = await TransactionModel.findOne({ status: "cancelled" }).lean();
      expect(cancelled).toMatchObject({
        transactionId: `${paymentNumber}-CANCELLED`,
        providerStatus: "cancelled",
      });

      // A duplicate cancel redirect is a no-op and returns the same outcome page.
      const repeat = await request(app)
        .get(`/api/payments/sslcommerz/redirect/cancel?payment=${encodeURIComponent(paymentNumber)}`)
        .expect(302);
      expect(repeat.headers.location).toBe(
        `http://localhost:3000/checkout/payment/cancel?payment=${paymentNumber}`,
      );
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(20);
      expect(await TransactionModel.countDocuments({ status: "cancelled" })).toBe(1);
    });

    it("returns raw failed/cancelled outcomes even when the gateway is not configured", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;

      const response = await request(unconfiguredApp)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "CANCELLED" })
        .expect(200);
      expect(response.body.data).toEqual({ received: true, paymentNumber, status: "cancelled" });
      expect((await PaymentModel.findOne({ paymentNumber }))?.status).toBe("cancelled");
      expect((await ProductModel.findById(fixtures.productId))?.stock).toBe(20);

      // A success callback on an unconfigured gateway is rejected after pending check.
      const second = await seedPayments(app, "pending-config@example.com");
      const secondPlaced = await placeOnline(app, second.jar, second.productId);
      const secondPayment = secondPlaced.payment.paymentNumber;
      const success = await request(unconfiguredApp)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: secondPayment, status: "VALID", val_id: "VAL-1" })
        .expect(503);
      expect(success.body.error.code).toBe("PAYMENT_NOT_CONFIGURED");
      expect((await PaymentModel.findOne({ paymentNumber: secondPayment }))?.status).toBe("pending");
      expect((await ProductModel.findById(second.productId))?.stock).toBe(18);
    });

    it("serves the updated payment status to the owner after settlement", async () => {
      const fixtures = await seedPayments();
      const placed = await placeOnline(app, fixtures.jar, fixtures.productId);
      const paymentNumber = placed.payment.paymentNumber;
      registerValidation("VAL-STATUS", paymentNumber, 22000, { bankTranId: "BANK-STATUS" });

      await request(app)
        .post("/api/payments/sslcommerz/ipn")
        .send({ tran_id: paymentNumber, status: "VALID", val_id: "VAL-STATUS" })
        .expect(200);

      const status = await authGet(app, fixtures.jar, `/api/payments/${paymentNumber}/status`).expect(200);
      expect(status.body.data.payment).toMatchObject({
        status: "paid",
        providerRef: "BANK-STATUS",
        validationId: "VAL-STATUS",
        paidAt: expect.any(String),
      });
      expect(status.body.data.orders[0]).toMatchObject({
        status: "pending",
        paymentStatus: "paid",
      });

      const { cookies: otherJar } = await createUserWithSession(app, { email: "other-status@example.com" });
      const other = await authGet(app, otherJar, `/api/payments/${paymentNumber}/status`).expect(404);
      expect(other.body.error.code).toBe("PAYMENT_NOT_FOUND");
    });
  });
});
