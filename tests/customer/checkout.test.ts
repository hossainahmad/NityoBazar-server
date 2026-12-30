import type { Express } from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { CartModel } from "../../src/modules/carts/cart.model.js";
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
} from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const gateway = new FakeSslCommerzGateway(false);
const app = createApp({ sslCommerzGateway: gateway });

const configuredGateway = new FakeSslCommerzGateway(true);
const configuredApp = createApp({ sslCommerzGateway: configuredGateway });
const stripeGateway = new FakeStripeGateway(true);
const stripeConfiguredApp = createApp({
  sslCommerzGateway: gateway,
  stripeGateway,
});

interface CheckoutFixtures {
  store1Id: string;
  store2Id: string;
  productAId: string;
  productBId: string;
  productCId: string;
  jar: CookieJar;
  userId: string;
}

async function seedCheckout(activeApp: Express = app, email = "checkout@example.com"): Promise<CheckoutFixtures> {
  const category = await createCategory({ slug: "vegetables", name: "Vegetables" });
  const store1 = await createStore({ slug: "alpha-store", name: "Alpha Store" });
  const store2 = await createStore({ slug: "beta-store", name: "Beta Store" });

  const productA = await createProduct({
    slug: "tomatoes",
    name: "Fresh Tomatoes",
    store: store1._id,
    category: category._id,
    regularPrice: 10000,
    discountedPrice: 8000,
    stock: 5,
    unit: "1 kg",
  });
  const productB = await createProduct({
    slug: "potatoes",
    name: "Potatoes",
    store: store1._id,
    category: category._id,
    regularPrice: 5000,
    discountedPrice: null,
    stock: 10,
    unit: "1 kg",
  });
  const productC = await createProduct({
    slug: "hilsa",
    name: "Padma Hilsa",
    store: store2._id,
    category: category._id,
    regularPrice: 20000,
    discountedPrice: 15000,
    stock: 2,
    unit: "500 g",
  });

  const { user, cookies: jar } = await createUserWithSession(activeApp, { email });
  return {
    store1Id: store1._id.toString(),
    store2Id: store2._id.toString(),
    productAId: productA._id.toString(),
    productBId: productB._id.toString(),
    productCId: productC._id.toString(),
    jar,
    userId: user._id.toString(),
  };
}

async function fillMultiStoreCart(
  activeApp: Express,
  fixtures: CheckoutFixtures,
): Promise<void> {
  await addToCart(activeApp, fixtures.jar, fixtures.productAId, 2);
  await addToCart(activeApp, fixtures.jar, fixtures.productBId, 1);
  await addToCart(activeApp, fixtures.jar, fixtures.productCId, 2);
}

function checkoutBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    deliveryAddress: defaultDeliveryAddress(),
    ...overrides,
  };
}

describe("checkout and order placement", () => {
  beforeAll(async () => {
    await connectTestDatabase("checkout");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    gateway.initCalls.length = 0;
    gateway.initError = null;
    configuredGateway.initCalls.length = 0;
    configuredGateway.initError = null;
    configuredGateway.validateCalls.length = 0;
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("requires an authenticated customer", async () => {
    await authPost(app, {}, "/api/orders", checkoutBody()).expect(401);

    const { cookies: managerJar } = await createUserWithSession(app, {
      email: "manager-checkout@example.com",
      role: "manager",
    });
    const forbidden = await authPost(app, managerJar, "/api/orders", checkoutBody()).expect(403);
    expect(forbidden.body.error.code).toBe("FORBIDDEN");
  });

  it("validates the checkout payload", async () => {
    const { jar } = await seedCheckout();

    const missingAddress = await authPost(app, jar, "/api/orders", {
      mode: "preview",
      paymentMethod: "cod",
    }).expect(422);
    expect(missingAddress.body.error.code).toBe("VALIDATION_ERROR");
    const paths = (
      missingAddress.body.error.details.issues as Array<{ path: string }>
    ).map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(["deliveryAddress"]));

    const invalidFields = await authPost(app, jar, "/api/orders", {
      mode: "place",
      paymentMethod: "card",
      deliveryAddress: { name: "A", phone: "x", address: "abc" },
    }).expect(422);
    const invalidPaths = (
      invalidFields.body.error.details.issues as Array<{ path: string }>
    ).map((issue) => issue.path);
    expect(invalidPaths).toEqual(
      expect.arrayContaining([
        "paymentMethod",
        "deliveryAddress.name",
        "deliveryAddress.phone",
        "deliveryAddress.address",
      ]),
    );
  });

  it("previews server totals without mutating the cart or stock", async () => {
    const fixtures = await seedCheckout();
    await fillMultiStoreCart(app, fixtures);

    const response = await authPost(app, fixtures.jar, "/api/orders", {
      mode: "preview",
      paymentMethod: "sslcommerz",
      deliveryAddress: defaultDeliveryAddress({ note: "Call before delivery" }),
    }).expect(200);

    const preview = response.body.data.preview;
    expect(preview).toMatchObject({
      paymentMethod: "sslcommerz",
      paymentOptions: { cod: true, sslcommerz: false, stripe: false },
      deliveryAddress: {
        name: "Rahim Uddin",
        phone: "+8801711000000",
        address: "House 12, Road 5, Dhanmondi",
        city: "Dhaka",
        note: "Call before delivery",
      },
      summary: {
        itemCount: 5,
        subtotal: 65000,
        discountTotal: 14000,
        deliveryCharge: 12000,
        total: 63000,
        unavailableCount: 0,
        deliveryFee: 6000,
        freeDeliveryThreshold: 150000,
      },
    });
    expect(preview.groups).toHaveLength(2);
    expect(preview.groups.map((group: { store: { slug: string } }) => group.store.slug)).toEqual([
      "alpha-store",
      "beta-store",
    ]);

    // Preview is read-only.
    expect(await OrderModel.countDocuments()).toBe(0);
    expect(await PaymentModel.countDocuments()).toBe(0);
    expect(await TransactionModel.countDocuments()).toBe(0);
    expect((await ProductModel.findById(fixtures.productAId))?.stock).toBe(5);
    expect(await CartModel.findOne({ user: fixtures.userId }).then((cart) => cart?.items.length)).toBe(3);

    // A configured gateway advertises SSLCommerz as available in preview.
    const configuredPreview = await authPost(configuredApp, fixtures.jar, "/api/orders", {
      mode: "preview",
      paymentMethod: "sslcommerz",
      deliveryAddress: defaultDeliveryAddress(),
    }).expect(200);
    expect(configuredPreview.body.data.preview.paymentOptions).toEqual({
      cod: true,
      sslcommerz: true,
      stripe: false,
    });
  });

  it("advertises Stripe only when its Checkout and webhook credentials are configured", async () => {
    const fixtures = await seedCheckout();
    await addToCart(app, fixtures.jar, fixtures.productAId, 1);
    const preview = await authPost(stripeConfiguredApp, fixtures.jar, "/api/orders", {
      mode: "preview",
      paymentMethod: "stripe",
      deliveryAddress: defaultDeliveryAddress(),
    }).expect(200);

    expect(preview.body.data.preview.paymentOptions).toEqual({
      cod: true,
      sslcommerz: false,
      stripe: true,
    });
  });

  it("rejects an empty cart and unavailable cart lines during preview", async () => {
    const fixtures = await seedCheckout();

    const empty = await authPost(app, fixtures.jar, "/api/orders", {
      mode: "preview",
      deliveryAddress: defaultDeliveryAddress(),
    }).expect(400);
    expect(empty.body.error.code).toBe("CART_EMPTY");

    await addToCart(app, fixtures.jar, fixtures.productAId, 2);
    await ProductModel.updateOne({ _id: fixtures.productAId }, { $set: { stock: 1 } });

    const unavailable = await authPost(app, fixtures.jar, "/api/orders", {
      mode: "place",
      deliveryAddress: defaultDeliveryAddress(),
    }).expect(409);
    expect(unavailable.body.error.code).toBe("CART_ITEMS_UNAVAILABLE");
    expect(unavailable.body.error.details).toEqual({
      items: [
        {
          productId: fixtures.productAId,
          name: "Fresh Tomatoes",
          reason: "Only 1 left in stock.",
        },
      ],
    });
    expect((await ProductModel.findById(fixtures.productAId))?.stock).toBe(1);
    expect(await OrderModel.countDocuments()).toBe(0);
  });

  it("places one COD order per store with server totals, atomic stock decrement and cleared cart", async () => {
    const fixtures = await seedCheckout();
    await fillMultiStoreCart(app, fixtures);

    const response = await authPost(
      app,
      fixtures.jar,
      "/api/orders",
      checkoutBody({ deliveryAddress: defaultDeliveryAddress({ note: "Leave at gate" }) }),
    ).expect(201);

    expect(response.body.success).toBe(true);
    const { orders, payment, paymentUrl } = response.body.data as {
      orders: Array<Record<string, unknown>>;
      payment: Record<string, unknown>;
      paymentUrl: string | null;
    };
    expect(paymentUrl).toBeNull();
    expect(orders).toHaveLength(2);

    const checkoutGroup = orders[0]?.checkoutGroup as string;
    expect(checkoutGroup).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(orders[1]?.checkoutGroup).toBe(checkoutGroup);

    expect(orders[0]).toMatchObject({
      orderNumber: expect.stringMatching(/^ORD-[A-F0-9]{16}$/),
      checkoutGroup,
      store: {
        id: fixtures.store1Id,
        name: "Alpha Store",
        slug: "alpha-store",
        logoUrl: null,
        phone: "+880 1711-000000",
      },
      items: [
        {
          productId: fixtures.productAId,
          name: "Fresh Tomatoes",
          unit: "1 kg",
          regularPrice: 10000,
          unitPrice: 8000,
          quantity: 2,
          lineTotal: 16000,
        },
        {
          productId: fixtures.productBId,
          name: "Potatoes",
          unit: "1 kg",
          regularPrice: 5000,
          unitPrice: 5000,
          quantity: 1,
          lineTotal: 5000,
        },
      ],
      subtotal: 25000,
      discountTotal: 4000,
      deliveryCharge: 6000,
      total: 27000,
      deliveryAddress: {
        name: "Rahim Uddin",
        phone: "+8801711000000",
        address: "House 12, Road 5, Dhanmondi",
        city: "Dhaka",
        note: "Leave at gate",
      },
      paymentMethod: "cod",
      paymentStatus: "unpaid",
      status: "pending",
      statusHistory: [
        {
          status: "pending",
          at: expect.any(String),
          by: fixtures.userId,
          note: "Order placed",
        },
      ],
      cancelledBy: null,
      cancelReason: null,
    });
    expect(orders[1]).toMatchObject({
      store: { id: fixtures.store2Id, name: "Beta Store", slug: "beta-store" },
      items: [
        {
          productId: fixtures.productCId,
          name: "Padma Hilsa",
          unit: "500 g",
          regularPrice: 20000,
          unitPrice: 15000,
          quantity: 2,
          lineTotal: 30000,
        },
      ],
      subtotal: 40000,
      discountTotal: 10000,
      deliveryCharge: 6000,
      total: 36000,
      paymentMethod: "cod",
      paymentStatus: "unpaid",
      status: "pending",
    });
    expect(orders[0]?.id).not.toBe(orders[1]?.id);

    expect(payment).toMatchObject({
      id: expect.any(String),
      paymentNumber: expect.stringMatching(/^PAY-[A-F0-9]{20}$/),
      checkoutGroup,
      method: "cod",
      provider: "cod",
      amount: 63000,
      status: "pending",
      providerRef: null,
      validationId: null,
      paidAt: null,
      failureReason: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });

    // Stock decremented exactly once and the cart is empty.
    expect((await ProductModel.findById(fixtures.productAId))?.stock).toBe(3);
    expect((await ProductModel.findById(fixtures.productBId))?.stock).toBe(9);
    expect((await ProductModel.findById(fixtures.productCId))?.stock).toBe(0);
    const cart = await authGet(app, fixtures.jar, "/api/cart").expect(200);
    expect(cart.body.data.cart.items).toEqual([]);
    expect(cart.body.data.cart.summary.itemCount).toBe(0);

    // Payment attempt and append-only transaction ledger entries were recorded.
    const storedPayment = await PaymentModel.findOne({ checkoutGroup });
    expect(storedPayment).not.toBeNull();
    const transactions = await TransactionModel.find({ payment: storedPayment?._id }).lean();
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      transactionId: `${payment.paymentNumber}-INIT`,
      checkoutGroup,
      orderNumbers: orders.map((order) => order.orderNumber),
      amount: 63000,
      method: "cod",
      status: "initiated",
      providerStatus: "cash_on_delivery",
    });

    // A second submit with an empty cart fails cleanly.
    const secondAttempt = await authPost(app, fixtures.jar, "/api/orders", checkoutBody()).expect(400);
    expect(secondAttempt.body.error.code).toBe("CART_EMPTY");
    expect(await OrderModel.countDocuments()).toBe(2);
  });

  it("uses live product prices at placement time, not prices from when the cart was built", async () => {
    const fixtures = await seedCheckout();
    await addToCart(app, fixtures.jar, fixtures.productAId, 1);

    await ProductModel.updateOne(
      { _id: fixtures.productAId },
      { $set: { name: "Organic Tomatoes", discountedPrice: 7000 } },
    );

    const response = await authPost(
      app,
      fixtures.jar,
      "/api/orders",
      checkoutBody({ paymentMethod: "cod", deliveryAddress: defaultDeliveryAddress() }),
    ).expect(201);

    const order = response.body.data.orders[0];
    expect(order).toMatchObject({
      items: [
        {
          name: "Organic Tomatoes",
          regularPrice: 10000,
          unitPrice: 7000,
          quantity: 1,
          lineTotal: 7000,
        },
      ],
      subtotal: 10000,
      discountTotal: 3000,
      deliveryCharge: 6000,
      total: 13000,
    });
    expect(response.body.data.payment.amount).toBe(13000);
  });

  it("keeps order snapshots immutable after the product changes or is deleted", async () => {
    const fixtures = await seedCheckout();
    await addToCart(app, fixtures.jar, fixtures.productAId, 2);

    const placed = await authPost(app, fixtures.jar, "/api/orders", checkoutBody()).expect(201);
    const orderId = placed.body.data.orders[0].id as string;

    await ProductModel.updateOne(
      { _id: fixtures.productAId },
      { $set: { name: "Renamed", regularPrice: 99900, discountedPrice: null } },
    );
    await ProductModel.deleteOne({ _id: fixtures.productAId });

    const detail = await authGet(app, fixtures.jar, `/api/orders/${orderId}`).expect(200);
    expect(detail.body.data.order).toMatchObject({
      items: [
        {
          productId: fixtures.productAId,
          name: "Fresh Tomatoes",
          regularPrice: 10000,
          unitPrice: 8000,
          quantity: 2,
          lineTotal: 16000,
        },
      ],
      subtotal: 20000,
      discountTotal: 4000,
      deliveryCharge: 6000,
      total: 22000,
    });
  });

  it("rejects SSLCommerz checkout explicitly when the gateway is not configured", async () => {
    const fixtures = await seedCheckout();
    await fillMultiStoreCart(app, fixtures);

    const response = await authPost(
      app,
      fixtures.jar,
      "/api/orders",
      checkoutBody({ paymentMethod: "sslcommerz" }),
    ).expect(503);

    expect(response.body).toEqual({
      success: false,
      error: {
        code: "PAYMENT_NOT_CONFIGURED",
        message: "Online payments are not configured on this server.",
      },
    });
    expect(await OrderModel.countDocuments()).toBe(0);
    expect(await PaymentModel.countDocuments()).toBe(0);
    expect(await TransactionModel.countDocuments()).toBe(0);
    expect((await ProductModel.findById(fixtures.productAId))?.stock).toBe(5);
    const cart = await authGet(app, fixtures.jar, "/api/cart").expect(200);
    expect(cart.body.data.cart.summary.itemCount).toBe(5);
  });

  it("rejects Stripe checkout without both server credentials before reserving inventory", async () => {
    const fixtures = await seedCheckout();
    await addToCart(app, fixtures.jar, fixtures.productAId, 1);

    const response = await authPost(
      app,
      fixtures.jar,
      "/api/orders",
      checkoutBody({ paymentMethod: "stripe" }),
    ).expect(503);

    expect(response.body.error.code).toBe("PAYMENT_NOT_CONFIGURED");
    expect(await OrderModel.countDocuments()).toBe(0);
    expect(await PaymentModel.countDocuments()).toBe(0);
    expect((await ProductModel.findById(fixtures.productAId))?.stock).toBe(5);
  });

  it("initializes a configured SSLCommerz checkout and returns the gateway redirect URL", async () => {
    const fixtures = await seedCheckout(configuredApp, "ssl-checkout@example.com");
    await fillMultiStoreCart(configuredApp, fixtures);
    configuredGateway.redirectUrl = "https://sandbox.sslcommerz.com/gwprocess/v4/redirect/abc123";

    const response = await authPost(
      configuredApp,
      fixtures.jar,
      "/api/orders",
      checkoutBody({ paymentMethod: "sslcommerz" }),
    ).expect(201);

    const { orders, payment, paymentUrl } = response.body.data;
    expect(paymentUrl).toBe("https://sandbox.sslcommerz.com/gwprocess/v4/redirect/abc123");
    expect(orders).toHaveLength(2);
    expect(payment).toMatchObject({
      method: "sslcommerz",
      provider: "sslcommerz",
      amount: 63000,
      status: "pending",
    });

    expect(configuredGateway.initCalls).toHaveLength(1);
    const initCall = configuredGateway.initCalls[0];
    expect(initCall).toMatchObject({
      paymentNumber: payment.paymentNumber,
      amount: 63000,
      customer: {
        name: "Rahim Uddin",
        email: "ssl-checkout@example.com",
        phone: "+8801711000000",
        address: "House 12, Road 5, Dhanmondi",
        city: "Dhaka",
      },
      productName: `NityoBazar order ${payment.paymentNumber}`,
      successUrl: `http://localhost:4000/api/payments/sslcommerz/redirect/success?payment=${payment.paymentNumber}`,
      failUrl: `http://localhost:4000/api/payments/sslcommerz/redirect/fail?payment=${payment.paymentNumber}`,
      cancelUrl: `http://localhost:4000/api/payments/sslcommerz/redirect/cancel?payment=${payment.paymentNumber}`,
      ipnUrl: "http://localhost:4000/api/payments/sslcommerz/ipn",
    });

    expect((await ProductModel.findById(fixtures.productAId))?.stock).toBe(3);
    const cart = await authGet(configuredApp, fixtures.jar, "/api/cart").expect(200);
    expect(cart.body.data.cart.items).toEqual([]);

    const transactions = await TransactionModel.find({ checkoutGroup: payment.checkoutGroup }).lean();
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      status: "initiated",
      providerStatus: "gateway_pending",
    });
  });

  it("compensates a failed gateway initialization: restores stock, cart and cancels orders", async () => {
    const fixtures = await seedCheckout(configuredApp, "ssl-fail@example.com");
    await fillMultiStoreCart(configuredApp, fixtures);
    configuredGateway.initError = new Error("gateway unreachable");

    const response = await authPost(
      configuredApp,
      fixtures.jar,
      "/api/orders",
      checkoutBody({ paymentMethod: "sslcommerz" }),
    ).expect(502);

    expect(response.body).toEqual({
      success: false,
      error: {
        code: "PAYMENT_INIT_FAILED",
        message: "We could not start the payment. Please try again.",
      },
    });

    // Stock restored and cart restored.
    expect((await ProductModel.findById(fixtures.productAId))?.stock).toBe(5);
    expect((await ProductModel.findById(fixtures.productBId))?.stock).toBe(10);
    expect((await ProductModel.findById(fixtures.productCId))?.stock).toBe(2);
    const cart = await authGet(configuredApp, fixtures.jar, "/api/cart").expect(200);
    expect(cart.body.data.cart.summary).toMatchObject({
      itemCount: 5,
      subtotal: 65000,
      total: 63000,
      unavailableCount: 0,
    });
    expect(
      (cart.body.data.cart.items as Array<{ productId: string; quantity: number }>).map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
      })),
    ).toEqual(
      expect.arrayContaining([
        { productId: fixtures.productAId, quantity: 2 },
        { productId: fixtures.productBId, quantity: 1 },
        { productId: fixtures.productCId, quantity: 2 },
      ]),
    );

    const orders = await OrderModel.find({}).lean();
    expect(orders).toHaveLength(2);
    for (const order of orders) {
      expect(order).toMatchObject({
        status: "cancelled",
        paymentStatus: "failed",
        cancelReason: "Payment could not be started.",
        cancelledBy: null,
      });
      expect(order.statusHistory.at(-1)).toMatchObject({
        status: "cancelled",
        note: "Payment could not be started.",
        by: null,
      });
    }

    const payment = await PaymentModel.findOne({}).lean();
    expect(payment).toMatchObject({
      status: "failed",
      failureReason: "Could not start the payment.",
    });
    expect(await TransactionModel.countDocuments()).toBe(2);
    const transaction = await TransactionModel.findOne({
      transactionId: `${payment?.paymentNumber}-INIT-FAILED`,
    }).lean();
    expect(transaction).toMatchObject({
      transactionId: `${payment?.paymentNumber}-INIT-FAILED`,
      status: "failed",
      providerStatus: "initialization_failed",
      amount: 63000,
    });

    const overview = await authGet(configuredApp, fixtures.jar, "/api/orders/overview").expect(200);
    expect(overview.body.data.overview).toMatchObject({
      totalOrders: 2,
      pendingOrders: 0,
      cancelledOrders: 2,
      completedOrders: 0,
    });
  });

  it("never oversells when two customers attempt to buy the last unit concurrently", async () => {
    const fixtures = await seedCheckout();
    const product = await createProduct({
      slug: "limited-honey",
      name: "Limited Honey",
      store: fixtures.store1Id,
      category: (await ProductModel.findById(fixtures.productAId))?.category ?? fixtures.store1Id,
      regularPrice: 30000,
      stock: 1,
    });
    const { cookies: secondJar } = await createUserWithSession(app, {
      email: "second-buyer@example.com",
    });

    await addToCart(app, fixtures.jar, product._id, 1);
    await addToCart(app, secondJar, product._id, 1);

    const [first, second] = await Promise.all([
      authPost(app, fixtures.jar, "/api/orders", checkoutBody()),
      authPost(app, secondJar, "/api/orders", checkoutBody()),
    ]);

    const statuses = [first.status, second.status].sort((left, right) => left - right);
    expect(statuses).toEqual([201, 409]);

    const failed = first.status === 409 ? first : second;
    expect(["CART_ITEMS_UNAVAILABLE", "INSUFFICIENT_STOCK"]).toContain(failed.body.error.code);

    expect((await ProductModel.findById(product._id))?.stock).toBe(0);
    const orders = await OrderModel.find({}).lean();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      status: "pending",
      paymentStatus: "unpaid",
      items: [
        expect.objectContaining({
          product: product._id,
          quantity: 1,
        }),
      ],
    });
    expect(await PaymentModel.countDocuments()).toBe(1);
    expect(await TransactionModel.countDocuments()).toBe(1);
  });
});
