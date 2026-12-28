import { randomBytes, randomUUID } from "node:crypto";

import type { Express } from "express";
import type { HydratedDocument } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { OrderModel, type Order, type OrderStatus } from "../../src/modules/orders/order.model.js";
import { PaymentModel } from "../../src/modules/payments/payment.model.js";
import { TransactionModel } from "../../src/modules/payments/transaction.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { createUserWithSession, type CookieJar } from "../helpers/auth.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import {
  FakeSslCommerzGateway,
  addToCart,
  authGet,
  authPost,
  defaultDeliveryAddress,
} from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const app = createApp();
const gateway = new FakeSslCommerzGateway(true);
const gatewayApp = createApp({ sslCommerzGateway: gateway });

interface SeededOrders {
  category: Awaited<ReturnType<typeof createCategory>>;
  store1: Awaited<ReturnType<typeof createStore>>;
  store2: Awaited<ReturnType<typeof createStore>>;
  productA: Awaited<ReturnType<typeof createProduct>>;
  productC: Awaited<ReturnType<typeof createProduct>>;
  userId: string;
  jar: CookieJar;
}

async function seedOrders(activeApp: Express = app, email = "orders@example.com"): Promise<SeededOrders> {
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
    stock: 20,
    unit: "1 kg",
  });
  const productC = await createProduct({
    slug: "hilsa",
    name: "Padma Hilsa",
    store: store2._id,
    category: category._id,
    regularPrice: 20000,
    discountedPrice: 15000,
    stock: 10,
    unit: "500 g",
  });
  const { user, cookies: jar } = await createUserWithSession(activeApp, { email });
  return { category, store1, store2, productA, productC, userId: user._id.toString(), jar };
}

async function placeOrder(
  activeApp: Express,
  jar: CookieJar,
  items: Array<{ productId: string; quantity: number }>,
  paymentMethod: "cod" | "sslcommerz" = "cod",
): Promise<{
  orders: Array<Record<string, unknown>>;
  payment: { paymentNumber: string; checkoutGroup: string; [key: string]: unknown };
  paymentUrl: string | null;
}> {
  for (const item of items) {
    await addToCart(activeApp, jar, item.productId, item.quantity);
  }
  const response = await authPost(activeApp, jar, "/api/orders", {
    paymentMethod,
    deliveryAddress: defaultDeliveryAddress(),
  }).expect(201);
  return response.body.data;
}

function createOrderDirect(input: {
  customer: string;
  store: string;
  product: string;
  status?: OrderStatus;
  createdAt: Date;
  total?: number;
}): Promise<HydratedDocument<Order>> {
  const total = input.total ?? 16000;
  return OrderModel.create({
    orderNumber: `ORD-TEST-${randomBytes(6).toString("hex").toUpperCase()}`,
    checkoutGroup: randomUUID(),
    customer: input.customer,
    store: input.store,
    items: [
      {
        product: input.product,
        name: "Direct Item",
        image: null,
        unit: "1 kg",
        regularPrice: 10000,
        unitPrice: 10000,
        quantity: 1,
        lineTotal: 10000,
      },
    ],
    subtotal: 10000,
    discountTotal: 0,
    deliveryCharge: 6000,
    total,
    deliveryAddress: defaultDeliveryAddress(),
    paymentMethod: "cod",
    paymentStatus: "unpaid",
    status: input.status ?? "pending",
    statusHistory: [{ status: input.status ?? "pending", at: input.createdAt, by: input.customer, note: null }],
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  }).then(async (doc) => {
    await OrderModel.updateOne(
      { _id: doc._id },
      { $set: { createdAt: input.createdAt, updatedAt: input.createdAt } },
      { timestamps: false },
    );
    doc.createdAt = input.createdAt;
    doc.updatedAt = input.createdAt;
    return doc;
  });
}

describe("customer orders", () => {
  beforeAll(async () => {
    await connectTestDatabase("orders");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    gateway.initCalls.length = 0;
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("requires an authenticated customer for order endpoints", async () => {
    await request(app).get("/api/orders").expect(401);
    await request(app).get("/api/orders/overview").expect(401);
    await request(app).get(`/api/orders/${"a".repeat(24)}`).expect(401);
    await request(app).post(`/api/orders/${"a".repeat(24)}/cancel`).expect(401);

    const { cookies: managerJar } = await createUserWithSession(app, {
      email: "manager-orders@example.com",
      role: "manager",
    });
    for (const path of ["/api/orders", "/api/orders/overview", `/api/orders/${"a".repeat(24)}`]) {
      const response = await authGet(app, managerJar, path).expect(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    }
    const forbiddenCancel = await authPost(
      app,
      managerJar,
      `/api/orders/${"a".repeat(24)}/cancel`,
    ).expect(403);
    expect(forbiddenCancel.body.error.code).toBe("FORBIDDEN");
  });

  describe("GET /api/orders/overview", () => {
    it("returns zeroed statistics and no recent orders for a new customer", async () => {
      const { jar } = await seedOrders();
      const response = await authGet(app, jar, "/api/orders/overview").expect(200);
      expect(response.body).toEqual({
        success: true,
        data: {
          overview: {
            totalOrders: 0,
            pendingOrders: 0,
            completedOrders: 0,
            cancelledOrders: 0,
            recentOrders: [],
          },
        },
      });
    });

    it("aggregates status counts and only the five most recent orders", async () => {
      const fixtures = await seedOrders();
      const start = Date.parse("2026-01-01T00:00:00.000Z");
      const statuses: OrderStatus[] = [
        "pending",
        "confirmed",
        "processing",
        "ready_for_delivery",
        "out_for_delivery",
        "delivered",
        "cancelled",
      ];

      const created: HydratedDocument<Order>[] = [];
      for (const [index, status] of statuses.entries()) {
        created.push(
          await createOrderDirect({
            customer: fixtures.userId,
            store: fixtures.store1._id.toString(),
            product: fixtures.productA._id.toString(),
            status,
            createdAt: new Date(start + index * 60_000),
            total: 16000 + index * 100,
          }),
        );
      }

      const response = await authGet(app, fixtures.jar, "/api/orders/overview").expect(200);
      const overview = response.body.data.overview;
      expect(overview).toMatchObject({
        totalOrders: 7,
        pendingOrders: 5,
        completedOrders: 1,
        cancelledOrders: 1,
      });
      expect(overview.recentOrders).toHaveLength(5);
      expect(overview.recentOrders.map((order: { id: string }) => order.id)).toEqual(
        created
          .slice(2)
          .reverse()
          .map((order) => order._id.toString()),
      );
      expect(overview.recentOrders[0]).toMatchObject({
        status: "cancelled",
        store: { id: fixtures.store1._id.toString(), name: "Alpha Store" },
        total: 16600,
      });
    });
  });

  describe("GET /api/orders", () => {
    it("groups orders by checkout, paginates newest first and isolates customers", async () => {
      const fixtures = await seedOrders();
      const first = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 1 },
      ]);
      const second = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 2 },
      ]);

      const { cookies: otherJar } = await createUserWithSession(app, {
        email: "other-orders@example.com",
      });
      await placeOrder(app, otherJar, [
        { productId: fixtures.productA._id.toString(), quantity: 1 },
      ]);

      const pageOne = await authGet(app, fixtures.jar, "/api/orders?limit=1&page=1").expect(200);
      expect(pageOne.body.meta).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });
      expect(pageOne.body.data.groups).toHaveLength(1);
      expect(pageOne.body.data.groups[0]).toMatchObject({
        checkoutGroup: second.orders[0]?.checkoutGroup,
        paymentMethod: "cod",
        paymentStatus: "unpaid",
        total: 22000,
        itemCount: 2,
        canCancel: true,
      });
      expect(pageOne.body.data.groups[0].orders).toHaveLength(1);
      expect(pageOne.body.data.groups[0].orders[0]).toMatchObject({
        id: second.orders[0]?.id,
        store: { name: "Alpha Store" },
      });
      expect(pageOne.body.data.groups[0].payment).toMatchObject({
        paymentNumber: second.payment.paymentNumber,
        amount: 22000,
        status: "pending",
      });

      const pageTwo = await authGet(app, fixtures.jar, "/api/orders?limit=1&page=2").expect(200);
      expect(pageTwo.body.meta).toEqual({ page: 2, limit: 1, total: 2, totalPages: 2 });
      expect(pageTwo.body.data.groups[0]).toMatchObject({
        checkoutGroup: first.orders[0]?.checkoutGroup,
        total: 14000,
        itemCount: 1,
      });

      const otherList = await authGet(app, otherJar, "/api/orders").expect(200);
      expect(otherList.body.meta).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1 });
      expect(otherList.body.data.groups).toHaveLength(1);
      expect(otherList.body.data.groups[0].orders[0].id).not.toBe(second.orders[0]?.id);

      const defaults = await authGet(app, fixtures.jar, "/api/orders").expect(200);
      expect(defaults.body.meta).toEqual({ page: 1, limit: 10, total: 2, totalPages: 1 });
      expect(defaults.body.data.groups.map((group: { checkoutGroup: string }) => group.checkoutGroup)).toEqual([
        second.orders[0]?.checkoutGroup,
        first.orders[0]?.checkoutGroup,
      ]);

      for (const query of ["page=0", "limit=0", "limit=51", "page=abc"]) {
        const invalid = await authGet(app, fixtures.jar, `/api/orders?${query}`).expect(422);
        expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
      }
    });

    it("lists every store order of a multi-store checkout under one group", async () => {
      const fixtures = await seedOrders();
      const placed = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 2 },
        { productId: fixtures.productC._id.toString(), quantity: 1 },
      ]);

      const list = await authGet(app, fixtures.jar, "/api/orders").expect(200);
      expect(list.body.meta.total).toBe(1);
      const group = list.body.data.groups[0];
      expect(group).toMatchObject({
        checkoutGroup: placed.orders[0]?.checkoutGroup,
        total: 22000 + 21000,
        itemCount: 3,
        canCancel: true,
      });
      expect(group.orders).toHaveLength(2);
      expect(group.orders.map((order: { store: { slug: string } }) => order.store.slug)).toEqual([
        "alpha-store",
        "beta-store",
      ]);
      expect(group.payment).toMatchObject({
        amount: 22000 + 21000,
        status: "pending",
      });
    });
  });

  describe("GET /api/orders/:id", () => {
    it("returns an owner's order with its payment and hides it from everyone else", async () => {
      const fixtures = await seedOrders();
      const placed = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 2 },
      ]);
      const orderId = placed.orders[0]?.id as string;

      const detail = await authGet(app, fixtures.jar, `/api/orders/${orderId}`).expect(200);
      expect(detail.body.data.order).toMatchObject({
        id: orderId,
        orderNumber: placed.orders[0]?.orderNumber,
        checkoutGroup: placed.orders[0]?.checkoutGroup,
        store: { name: "Alpha Store" },
        items: [
          {
            productId: fixtures.productA._id.toString(),
            name: "Fresh Tomatoes",
            quantity: 2,
            unitPrice: 8000,
            lineTotal: 16000,
          },
        ],
        subtotal: 20000,
        discountTotal: 4000,
        deliveryCharge: 6000,
        total: 22000,
        status: "pending",
        paymentStatus: "unpaid",
      });
      expect(detail.body.data.payment).toMatchObject({
        paymentNumber: placed.payment.paymentNumber,
        amount: 22000,
        method: "cod",
        status: "pending",
      });

      const { cookies: otherJar } = await createUserWithSession(app, {
        email: "snoop@example.com",
      });
      const other = await authGet(app, otherJar, `/api/orders/${orderId}`).expect(404);
      expect(other.body).toEqual({
        success: false,
        error: { code: "ORDER_NOT_FOUND", message: "Order not found." },
      });

      const invalid = await authGet(app, fixtures.jar, "/api/orders/not-an-id").expect(422);
      expect(invalid.body.error.code).toBe("VALIDATION_ERROR");

      const missing = await authGet(app, fixtures.jar, `/api/orders/${"a".repeat(24)}`).expect(404);
      expect(missing.body.error.code).toBe("ORDER_NOT_FOUND");
    });
  });

  describe("POST /api/orders/:id/cancel", () => {
    it("cancels a pending COD checkout, restores stock once and records the ledger event", async () => {
      const fixtures = await seedOrders();
      const placed = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 2 },
      ]);
      const orderId = placed.orders[0]?.id as string;
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(18);

      const response = await authPost(app, fixtures.jar, `/api/orders/${orderId}/cancel`, {
        reason: "Changed my mind",
      }).expect(200);

      expect(response.body.data.orders).toHaveLength(1);
      expect(response.body.data.orders[0]).toMatchObject({
        id: orderId,
        status: "cancelled",
        paymentStatus: "unpaid",
        cancelledBy: fixtures.userId,
        cancelReason: "Changed my mind",
      });
      expect(response.body.data.orders[0].statusHistory.at(-1)).toMatchObject({
        status: "cancelled",
        by: fixtures.userId,
        note: "Changed my mind",
      });
      expect(response.body.data.payment).toMatchObject({
        paymentNumber: placed.payment.paymentNumber,
        status: "cancelled",
        failureReason: "Changed my mind",
      });

      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(20);
      const storedPayment = await PaymentModel.findOne({}).lean();
      const transactions = await TransactionModel.find({}).lean();
      expect(transactions).toHaveLength(2);
      expect(
        transactions.find((entry) => entry.status === "cancelled"),
      ).toMatchObject({
        transactionId: `${storedPayment?.paymentNumber}-CANCELLED`,
        providerStatus: "customer_cancelled",
        rawMeta: { reason: "Changed my mind" },
      });

      // Cancelling again is rejected and never restores stock a second time.
      const again = await authPost(app, fixtures.jar, `/api/orders/${orderId}/cancel`).expect(409);
      expect(again.body.error.code).toBe("ORDER_NOT_CANCELLABLE");
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(20);
      expect(await TransactionModel.countDocuments({ status: "cancelled" })).toBe(1);

      const list = await authGet(app, fixtures.jar, "/api/orders").expect(200);
      expect(list.body.data.groups[0].canCancel).toBe(false);
    });

    it("uses a default note when no reason is supplied", async () => {
      const fixtures = await seedOrders();
      const placed = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 1 },
      ]);
      const orderId = placed.orders[0]?.id as string;

      const response = await authPost(app, fixtures.jar, `/api/orders/${orderId}/cancel`).expect(200);
      expect(response.body.data.orders[0]).toMatchObject({
        status: "cancelled",
        cancelledBy: fixtures.userId,
        cancelReason: null,
      });
      expect(response.body.data.orders[0].statusHistory.at(-1)).toMatchObject({
        status: "cancelled",
        note: "Cancelled by customer.",
      });
      expect(response.body.data.payment).toMatchObject({
        status: "cancelled",
        failureReason: "Cancelled by customer.",
      });
    });

    it("cancels every store order of a multi-store checkout and restores all stock", async () => {
      const fixtures = await seedOrders();
      const placed = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 2 },
        { productId: fixtures.productC._id.toString(), quantity: 1 },
      ]);
      expect(placed.orders).toHaveLength(2);
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(18);
      expect((await ProductModel.findById(fixtures.productC._id))?.stock).toBe(9);

      const response = await authPost(
        app,
        fixtures.jar,
        `/api/orders/${placed.orders[0]?.id as string}/cancel`,
        { reason: "Ordered too much" },
      ).expect(200);

      expect(response.body.data.orders).toHaveLength(2);
      for (const order of response.body.data.orders) {
        expect(order).toMatchObject({
          status: "cancelled",
          paymentStatus: "unpaid",
          cancelledBy: fixtures.userId,
          cancelReason: "Ordered too much",
        });
      }
      expect(response.body.data.payment).toMatchObject({ status: "cancelled" });
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(20);
      expect((await ProductModel.findById(fixtures.productC._id))?.stock).toBe(10);

      // Cancelling the sibling order in the same group is also rejected.
      const sibling = await authPost(
        app,
        fixtures.jar,
        `/api/orders/${placed.orders[1]?.id as string}/cancel`,
      ).expect(409);
      expect(sibling.body.error.code).toBe("ORDER_NOT_CANCELLABLE");
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(20);
      expect((await ProductModel.findById(fixtures.productC._id))?.stock).toBe(10);
    });

    it("rejects cancellation once the order is no longer pending", async () => {
      const fixtures = await seedOrders();
      const placed = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 2 },
      ]);
      const orderId = placed.orders[0]?.id as string;
      await OrderModel.updateOne({ _id: orderId }, { $set: { status: "confirmed" } });

      const response = await authPost(app, fixtures.jar, `/api/orders/${orderId}/cancel`).expect(409);
      expect(response.body.error.code).toBe("ORDER_NOT_CANCELLABLE");
      expect(response.body.error.message).toContain("no longer be cancelled");
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(18);
      expect((await OrderModel.findById(orderId))?.status).toBe("confirmed");
      expect((await PaymentModel.findOne({}))?.status).toBe("pending");
    });

    it("does not let another customer cancel someone else's order", async () => {
      const fixtures = await seedOrders();
      const placed = await placeOrder(app, fixtures.jar, [
        { productId: fixtures.productA._id.toString(), quantity: 1 },
      ]);
      const { cookies: otherJar } = await createUserWithSession(app, {
        email: "cancel-snoop@example.com",
      });

      const response = await authPost(
        app,
        otherJar,
        `/api/orders/${placed.orders[0]?.id as string}/cancel`,
      ).expect(404);
      expect(response.body.error.code).toBe("ORDER_NOT_FOUND");
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(19);
      expect((await OrderModel.findById(placed.orders[0]?.id))?.status).toBe("pending");
    });

    it("cancels a pending online payment and marks its orders failed", async () => {
      const fixtures = await seedOrders(gatewayApp, "online-pending@example.com");
      const placed = await placeOrder(
        gatewayApp,
        fixtures.jar,
        [{ productId: fixtures.productA._id.toString(), quantity: 2 }],
        "sslcommerz",
      );
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(18);

      const response = await authPost(
        gatewayApp,
        fixtures.jar,
        `/api/orders/${placed.orders[0]?.id as string}/cancel`,
        { reason: "Payment taking too long" },
      ).expect(200);

      expect(response.body.data.orders[0]).toMatchObject({
        status: "cancelled",
        paymentStatus: "failed",
        cancelledBy: fixtures.userId,
        cancelReason: "Payment taking too long",
      });
      expect(response.body.data.payment).toMatchObject({
        method: "sslcommerz",
        status: "cancelled",
        failureReason: "Payment taking too long",
      });
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(20);
      expect(await TransactionModel.countDocuments({ status: "cancelled" })).toBe(1);
    });

    it("cancels paid online orders as refund_pending while keeping the payment paid", async () => {
      const fixtures = await seedOrders(gatewayApp, "online-paid@example.com");
      const placed = await placeOrder(
        gatewayApp,
        fixtures.jar,
        [{ productId: fixtures.productA._id.toString(), quantity: 2 }],
        "sslcommerz",
      );
      const orderId = placed.orders[0]?.id as string;

      // Simulate a validated, paid online payment.
      await PaymentModel.updateOne(
        { paymentNumber: placed.payment.paymentNumber },
        { $set: { status: "paid", paidAt: new Date(), providerRef: "BANK-1", validationId: "VAL-1" } },
      );
      await OrderModel.updateOne({ _id: orderId }, { $set: { paymentStatus: "paid" } });

      const response = await authPost(gatewayApp, fixtures.jar, `/api/orders/${orderId}/cancel`, {
        reason: "Found it cheaper elsewhere",
      }).expect(200);

      expect(response.body.data.orders[0]).toMatchObject({
        status: "cancelled",
        paymentStatus: "refund_pending",
      });
      expect(response.body.data.payment).toMatchObject({
        status: "paid",
        providerRef: "BANK-1",
        validationId: "VAL-1",
      });
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(20);
      expect(await TransactionModel.countDocuments({ status: "cancelled" })).toBe(0);

      const again = await authPost(gatewayApp, fixtures.jar, `/api/orders/${orderId}/cancel`).expect(409);
      expect(again.body.error.code).toBe("ORDER_NOT_CANCELLABLE");
      expect((await ProductModel.findById(fixtures.productA._id))?.stock).toBe(20);
    });
  });
});
