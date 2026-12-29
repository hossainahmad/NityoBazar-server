import { randomBytes, randomUUID } from "node:crypto";

import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import {
  ORDER_STATUSES,
  OrderModel,
  type DeliveryAddress,
  type OrderPaymentStatus,
  type OrderStatus,
  type PaymentMethod,
} from "../../src/modules/orders/order.model.js";
import { PaymentModel, type PaymentStatus } from "../../src/modules/payments/payment.model.js";
import { TransactionModel } from "../../src/modules/payments/transaction.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import { createUserDirect, createUserWithSession } from "../helpers/auth.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import { authGet, authPatch, defaultDeliveryAddress } from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";
import { createManagerContext } from "../helpers/manager.js";

const app = createApp();

interface DirectOrderInput {
  store: Types.ObjectId | string;
  customer: Types.ObjectId | string;
  product: Types.ObjectId | string;
  orderNumber?: string;
  checkoutGroup?: string;
  quantity?: number;
  status?: OrderStatus;
  paymentMethod?: PaymentMethod;
  paymentStatus?: OrderPaymentStatus;
  deliveryAddress?: Partial<DeliveryAddress>;
  total?: number;
  createdAt?: Date;
}

interface DirectOrderResult {
  id: string;
  orderNumber: string;
  checkoutGroup: string;
  total: number;
  status: OrderStatus;
}

/** Inserts an order snapshot directly; stock is not decremented automatically. */
async function createOrderDirect(input: DirectOrderInput): Promise<DirectOrderResult> {
  const quantity = input.quantity ?? 1;
  const createdAt = input.createdAt ?? new Date();
  const status = input.status ?? "pending";
  const paymentMethod = input.paymentMethod ?? "cod";
  const paymentStatus = input.paymentStatus ?? "unpaid";
  const orderNumber =
    input.orderNumber ?? `ORD-MGR-${randomBytes(5).toString("hex").toUpperCase()}`;
  const checkoutGroup = input.checkoutGroup ?? randomUUID();
  const unitPrice = 10000;
  const subtotal = unitPrice * quantity;
  const deliveryCharge = 6000;

  const doc = await OrderModel.create({
    orderNumber,
    checkoutGroup,
    customer: input.customer,
    store: input.store,
    items: [
      {
        product: input.product,
        name: "Manager Snapshot Item",
        image: null,
        unit: "1 kg",
        regularPrice: unitPrice,
        unitPrice,
        quantity,
        lineTotal: subtotal,
      },
    ],
    subtotal,
    discountTotal: 0,
    deliveryCharge,
    total: input.total ?? subtotal + deliveryCharge,
    deliveryAddress: { ...defaultDeliveryAddress(), ...input.deliveryAddress },
    paymentMethod,
    paymentStatus,
    status,
    statusHistory: [{ status, at: createdAt, by: input.customer, note: null }],
  });

  if (input.createdAt) {
    // Mongoose marks createdAt immutable, so bypass it with the raw driver.
    await OrderModel.collection.updateOne(
      { _id: doc._id },
      { $set: { createdAt: input.createdAt, updatedAt: input.createdAt } },
    );
  }

  return {
    id: doc._id.toString(),
    orderNumber,
    checkoutGroup,
    total: doc.total,
    status,
  };
}

interface DirectPaymentInput {
  checkoutGroup: string;
  customer: Types.ObjectId | string;
  method?: PaymentMethod;
  status?: PaymentStatus;
  amount?: number;
  paidAt?: Date | null;
  paymentNumber?: string;
}

async function createPaymentDirect(input: DirectPaymentInput) {
  return PaymentModel.create({
    paymentNumber: input.paymentNumber ?? `PAY-MGR-${randomBytes(5).toString("hex").toUpperCase()}`,
    checkoutGroup: input.checkoutGroup,
    customer: input.customer,
    method: input.method ?? "cod",
    provider: input.method === "sslcommerz" ? "sslcommerz" : "cod",
    amount: input.amount ?? 16000,
    status: input.status ?? "pending",
    paidAt: input.paidAt ?? null,
    failureReason: null,
  });
}

function listOrders(cookies: Record<string, string>, query = ""): request.Test {
  return authGet(app, cookies, `/api/manager/orders${query}`);
}

function getOrder(cookies: Record<string, string>, orderId: string): request.Test {
  return authGet(app, cookies, `/api/manager/orders/${orderId}`);
}

function patchStatus(
  cookies: Record<string, string>,
  orderId: string,
  body: Record<string, unknown>,
): request.Test {
  return authPatch(app, cookies, `/api/manager/orders/${orderId}/status`, body);
}

describe("manager orders", () => {
  beforeAll(async () => {
    await connectTestDatabase("manager_orders");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("authorization and isolation", () => {
    it("requires authentication on order routes", async () => {
      const orderId = new Types.ObjectId().toString();

      await request(app).get("/api/manager/orders").expect(401);
      await request(app).get(`/api/manager/orders/${orderId}`).expect(401);
      await request(app)
        .patch(`/api/manager/orders/${orderId}/status`)
        .send({ status: "confirmed" })
        .expect(401);
    });

    it.each(["customer", "admin"] as const)(
      "forbids %s accounts from manager order routes",
      async (role) => {
        const { cookies } = await createUserWithSession(app, {
          email: `${role}-manager-orders@example.com`,
          role,
        });
        const orderId = new Types.ObjectId().toString();

        const list = await listOrders(cookies).expect(403);
        expect(list.body.error.code).toBe("FORBIDDEN");

        const detail = await getOrder(cookies, orderId).expect(403);
        expect(detail.body.error.code).toBe("FORBIDDEN");

        const update = await patchStatus(cookies, orderId, { status: "confirmed" }).expect(403);
        expect(update.body.error.code).toBe("FORBIDDEN");
      },
    );

    it("returns MANAGER_STORE_NOT_FOUND for unassigned managers", async () => {
      const { cookies } = await createManagerContext(app, {
        email: "unassigned-orders@example.com",
        assignStore: false,
      });
      const orderId = new Types.ObjectId().toString();

      const list = await listOrders(cookies).expect(404);
      expect(list.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");
      const detail = await getOrder(cookies, orderId).expect(404);
      expect(detail.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");
      const update = await patchStatus(cookies, orderId, { status: "confirmed" }).expect(404);
      expect(update.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");
    });

    it("never exposes or mutates another store's order", async () => {
      const own = await createManagerContext(app, {
        email: "own-orders@example.com",
        storeSlug: "own-store",
      });
      const other = await createManagerContext(app, {
        email: "other-orders@example.com",
        storeSlug: "other-store",
      });
      const category = await createCategory({ slug: "pantry" });
      const ownProduct = await createProduct({
        slug: "own-product",
        store: own.store._id,
        category: category._id,
      });
      const otherProduct = await createProduct({
        slug: "other-product",
        store: other.store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "isolation-customer@example.com" });
      const ownOrder = await createOrderDirect({
        store: own.store._id,
        customer: customer._id,
        product: ownProduct._id,
      });
      const foreignOrder = await createOrderDirect({
        store: other.store._id,
        customer: customer._id,
        product: otherProduct._id,
      });

      const list = await listOrders(own.cookies).expect(200);
      expect(list.body.meta).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1 });
      expect((list.body.data.orders as Array<{ id: string }>).map((order) => order.id)).toEqual([
        ownOrder.id,
      ]);

      const detail = await getOrder(own.cookies, foreignOrder.id).expect(404);
      expect(detail.body.error.code).toBe("ORDER_NOT_FOUND");

      const update = await patchStatus(own.cookies, foreignOrder.id, {
        status: "confirmed",
      }).expect(404);
      expect(update.body.error.code).toBe("ORDER_NOT_FOUND");

      const foreignPersisted = await OrderModel.findById(foreignOrder.id).lean();
      expect(foreignPersisted?.status).toBe("pending");
      expect(foreignPersisted?.statusHistory).toHaveLength(1);
      expect(foreignPersisted?.statusHistory[0]?.by?.toString()).toBe(customer._id.toString());
    });

    it("rejects malformed identifiers with 422", async () => {
      const { cookies } = await createManagerContext(app);

      const detail = await getOrder(cookies, "not-an-order-id").expect(422);
      expect(detail.body.error.code).toBe("VALIDATION_ERROR");

      const update = await patchStatus(cookies, "not-an-order-id", { status: "confirmed" }).expect(
        422,
      );
      expect(update.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("GET /api/manager/orders", () => {
    it("returns only own-store orders with customer details and own store summary", async () => {
      const { cookies, store } = await createManagerContext(app, {
        storeFields: {
          name: "Detail Grocery",
          logoUrl: "https://example.com/detail-logo.png",
          address: "45 Lake View Road, Dhaka",
          phone: "+880 1711-555666",
        },
      });
      const otherStore = await createStore({ slug: "other-store" });
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "detail-order-product",
        store: store._id,
        category: category._id,
      });
      const otherProduct = await createProduct({
        slug: "other-order-product",
        store: otherStore._id,
        category: category._id,
      });
      const customer = await createUserDirect({
        name: "Customer Person",
        email: "customer-person@example.com",
      });
      await UserModel.updateOne(
        { _id: customer._id },
        { $set: { phone: "+8801700001234" } },
      );
      const createdAt = new Date("2026-04-01T10:30:00.000Z");
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        quantity: 2,
        deliveryAddress: { name: "Receiver Name", phone: "+8801811112222" },
        createdAt,
      });
      await createOrderDirect({
        store: otherStore._id,
        customer: customer._id,
        product: otherProduct._id,
      });

      const response = await listOrders(cookies).expect(200);
      expect(response.body.meta).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1 });

      const orders = response.body.data.orders as Array<Record<string, unknown>>;
      expect(orders).toHaveLength(1);
      expect(orders[0]).toEqual({
        id: order.id,
        orderNumber: order.orderNumber,
        checkoutGroup: order.checkoutGroup,
        store: {
          id: store._id.toString(),
          name: "Detail Grocery",
          slug: "assigned-store",
          logoUrl: "https://example.com/detail-logo.png",
          address: "45 Lake View Road, Dhaka",
          phone: "+880 1711-555666",
        },
        items: [
          {
            productId: product._id.toString(),
            name: "Manager Snapshot Item",
            image: null,
            unit: "1 kg",
            regularPrice: 10000,
            unitPrice: 10000,
            quantity: 2,
            lineTotal: 20000,
          },
        ],
        subtotal: 20000,
        discountTotal: 0,
        deliveryCharge: 6000,
        total: 26000,
        deliveryAddress: {
          name: "Receiver Name",
          phone: "+8801811112222",
          address: "House 12, Road 5, Dhanmondi",
          city: "Dhaka",
        },
        paymentMethod: "cod",
        paymentStatus: "unpaid",
        status: "pending",
        statusHistory: [
          {
            status: "pending",
            at: createdAt.toISOString(),
            by: customer._id.toString(),
            note: null,
          },
        ],
        cancelledBy: null,
        cancelReason: null,
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
        customer: {
          id: customer._id.toString(),
          name: "Customer Person",
          email: "customer-person@example.com",
          phone: "+8801700001234",
        },
      });
    });

    it("falls back to the delivery address when the customer account no longer exists", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "deleted-customer-product",
        store: store._id,
        category: category._id,
      });
      const missingCustomerId = new Types.ObjectId();
      const order = await createOrderDirect({
        store: store._id,
        customer: missingCustomerId,
        product: product._id,
        deliveryAddress: { name: "Walk-in Receiver", phone: "+8801912345678" },
      });

      const list = await listOrders(cookies).expect(200);
      expect(list.body.data.orders[0].customer).toEqual({
        id: missingCustomerId.toString(),
        name: "Walk-in Receiver",
        email: "",
        phone: "+8801912345678",
      });

      const detail = await getOrder(cookies, order.id).expect(200);
      expect(detail.body.data.order.customer).toEqual({
        id: missingCustomerId.toString(),
        name: "Walk-in Receiver",
        email: "",
        phone: "+8801912345678",
      });
    });

    it("filters by every order status", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "status-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "status-customer@example.com" });
      const byStatus = new Map<OrderStatus, string>();

      for (const [index, status] of ORDER_STATUSES.entries()) {
        const order = await createOrderDirect({
          store: store._id,
          customer: customer._id,
          product: product._id,
          status,
          createdAt: new Date(Date.UTC(2026, 3, 1, 0, index)),
        });
        byStatus.set(status, order.orderNumber);
      }

      for (const status of ORDER_STATUSES) {
        const response = await listOrders(cookies, `?status=${status}`).expect(200);
        expect(response.body.meta).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1 });
        expect(
          (response.body.data.orders as Array<{ orderNumber: string }>).map(
            (order) => order.orderNumber,
          ),
        ).toEqual([byStatus.get(status)]);
      }

      const all = await listOrders(cookies, "?status=all").expect(200);
      expect(all.body.meta.total).toBe(ORDER_STATUSES.length);
    });

    it("searches order number, delivery details and customer name/email literally", async () => {
      const { cookies, store } = await createManagerContext(app);
      const otherStore = await createStore({ slug: "other-store" });
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "search-product",
        store: store._id,
        category: category._id,
      });
      const otherProduct = await createProduct({
        slug: "search-other-product",
        store: otherStore._id,
        category: category._id,
      });
      const ayesha = await createUserDirect({
        name: "Ayesha Khan",
        email: "ayesha@example.com",
      });
      const bashir = await createUserDirect({
        name: "Bashir Ali",
        email: "bashir@example.com",
      });
      const ayeshaOrder = await createOrderDirect({
        store: store._id,
        customer: ayesha._id,
        product: product._id,
        orderNumber: "ORD-AYESHA-100%",
        status: "confirmed",
        deliveryAddress: { name: "Different Receiver", phone: "+8801711111111" },
      });
      const bashirOrder = await createOrderDirect({
        store: store._id,
        customer: bashir._id,
        product: product._id,
        orderNumber: "ORD-BASHIR-200",
        deliveryAddress: { name: "Karim (VIP)", phone: "+8801822222222" },
      });
      await createOrderDirect({
        store: otherStore._id,
        customer: ayesha._id,
        product: otherProduct._id,
        orderNumber: "ORD-OTHER-AYESHA",
      });

      async function search(query: string): Promise<string[]> {
        const response = await listOrders(cookies, query).expect(200);
        return (response.body.data.orders as Array<{ orderNumber: string }>).map(
          (order) => order.orderNumber,
        );
      }

      expect(await search("?q=ayesha")).toEqual([ayeshaOrder.orderNumber]);
      expect(await search("?q=AYESHA%40EXAMPLE.COM")).toEqual([ayeshaOrder.orderNumber]);
      expect(await search("?q=bashir")).toEqual([bashirOrder.orderNumber]);
      expect(await search("?q=Receiver")).toEqual([ayeshaOrder.orderNumber]);
      expect(await search("?q=Karim")).toEqual([bashirOrder.orderNumber]);
      expect(await search("?q=01822222222")).toEqual([bashirOrder.orderNumber]);
      expect(await search("?q=ORD-AYESHA")).toEqual([ayeshaOrder.orderNumber]);
      expect(await search(`?q=${encodeURIComponent("100%")}`)).toEqual([
        ayeshaOrder.orderNumber,
      ]);
      expect(await search(`?q=${encodeURIComponent("(VIP)")}`)).toEqual([
        bashirOrder.orderNumber,
      ]);
      expect(await search(`?q=${encodeURIComponent(".*")}`)).toEqual([]);
      expect(await search("?q=ayesha&status=confirmed")).toEqual([ayeshaOrder.orderNumber]);
      expect(await search("?q=ayesha&status=pending")).toEqual([]);
    });

    it("sorts newest first and paginates with meta", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "pagination-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "pagination-customer@example.com" });
      const base = Date.UTC(2026, 4, 1, 0, 0, 0);

      for (let index = 0; index < 12; index += 1) {
        await createOrderDirect({
          store: store._id,
          customer: customer._id,
          product: product._id,
          orderNumber: `ORD-PAGE-${String(index).padStart(2, "0")}`,
          createdAt: new Date(base + index * 60_000),
        });
      }

      const defaultPage = await listOrders(cookies).expect(200);
      expect(defaultPage.body.meta).toEqual({ page: 1, limit: 10, total: 12, totalPages: 2 });
      expect(
        (defaultPage.body.data.orders as Array<{ orderNumber: string }>).map(
          (order) => order.orderNumber,
        ),
      ).toEqual([
        "ORD-PAGE-11",
        "ORD-PAGE-10",
        "ORD-PAGE-09",
        "ORD-PAGE-08",
        "ORD-PAGE-07",
        "ORD-PAGE-06",
        "ORD-PAGE-05",
        "ORD-PAGE-04",
        "ORD-PAGE-03",
        "ORD-PAGE-02",
      ]);

      const pageOne = await listOrders(cookies, "?limit=5&page=1").expect(200);
      expect(pageOne.body.meta).toEqual({ page: 1, limit: 5, total: 12, totalPages: 3 });
      expect(
        (pageOne.body.data.orders as Array<{ orderNumber: string }>).map(
          (order) => order.orderNumber,
        ),
      ).toEqual(["ORD-PAGE-11", "ORD-PAGE-10", "ORD-PAGE-09", "ORD-PAGE-08", "ORD-PAGE-07"]);

      const pageThree = await listOrders(cookies, "?limit=5&page=3").expect(200);
      expect(pageThree.body.meta).toEqual({ page: 3, limit: 5, total: 12, totalPages: 3 });
      expect(
        (pageThree.body.data.orders as Array<{ orderNumber: string }>).map(
          (order) => order.orderNumber,
        ),
      ).toEqual(["ORD-PAGE-01", "ORD-PAGE-00"]);

      const beyond = await listOrders(cookies, "?limit=5&page=4").expect(200);
      expect(beyond.body.meta).toEqual({ page: 4, limit: 5, total: 12, totalPages: 3 });
      expect(beyond.body.data.orders).toEqual([]);
    });

    it("validates order list query parameters", async () => {
      const { cookies } = await createManagerContext(app);

      for (const query of [
        "?status=shipped",
        "?page=0",
        "?page=1.5",
        "?limit=0",
        "?limit=51",
        `?q=${"a".repeat(101)}`,
      ]) {
        const response = await listOrders(cookies, query).expect(422);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
      }
    });
  });

  describe("GET /api/manager/orders/:id", () => {
    it("returns an own-store order with customer details", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "order-detail-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({
        name: "Detail Customer",
        email: "detail-customer@example.com",
      });
      await UserModel.updateOne({ _id: customer._id }, { $set: { phone: "+8801710101010" } });
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        status: "processing",
        paymentMethod: "sslcommerz",
        paymentStatus: "paid",
        deliveryAddress: { name: "Detail Receiver", phone: "+8801810101010", city: "Sylhet" },
      });

      const response = await getOrder(cookies, order.id).expect(200);
      expect(response.body.data.order).toMatchObject({
        id: order.id,
        orderNumber: order.orderNumber,
        status: "processing",
        paymentMethod: "sslcommerz",
        paymentStatus: "paid",
        deliveryAddress: {
          name: "Detail Receiver",
          phone: "+8801810101010",
          city: "Sylhet",
        },
        customer: {
          id: customer._id.toString(),
          name: "Detail Customer",
          email: "detail-customer@example.com",
          phone: "+8801710101010",
        },
        store: { id: store._id.toString(), slug: "assigned-store" },
      });
    });

    it("returns ORDER_NOT_FOUND for an unknown valid identifier", async () => {
      const { cookies } = await createManagerContext(app);

      const response = await getOrder(cookies, new Types.ObjectId().toString()).expect(404);
      expect(response.body.error.code).toBe("ORDER_NOT_FOUND");
    });
  });

  describe("PATCH /api/manager/orders/:id/status lifecycle", () => {
    it("walks through the full lifecycle, appends history and keeps the online payment intact", async () => {
      const { cookies, store, manager } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "lifecycle-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "lifecycle-customer@example.com" });
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        status: "pending",
        paymentMethod: "sslcommerz",
        paymentStatus: "paid",
      });

      const steps: Array<{
        status: OrderStatus;
        payloadNote?: string;
        expectedNote: string | null;
      }> = [
        {
          status: "confirmed",
          payloadNote: "Order confirmed by store",
          expectedNote: "Order confirmed by store",
        },
        { status: "processing", payloadNote: "  Packed carefully  ", expectedNote: "Packed carefully" },
        { status: "ready_for_delivery", expectedNote: null },
        { status: "out_for_delivery", payloadNote: "   ", expectedNote: null },
        { status: "delivered", payloadNote: "Handed to customer", expectedNote: "Handed to customer" },
      ];

      for (const [index, step] of steps.entries()) {
        const body: Record<string, unknown> = { status: step.status };
        if (step.payloadNote !== undefined) body.note = step.payloadNote;

        const response = await patchStatus(cookies, order.id, body).expect(200);
        const updated = response.body.data.order as {
          status: string;
          paymentStatus: string;
          statusHistory: Array<{
            status: string;
            at: string;
            by: string | null;
            note: string | null;
          }>;
        };

        expect(updated.status).toBe(step.status);
        expect(updated.paymentStatus).toBe("paid");
        expect(updated.statusHistory).toHaveLength(index + 2);
        expect(updated.statusHistory.at(-1)).toMatchObject({
          status: step.status,
          by: manager._id.toString(),
          note: step.expectedNote,
        });
        expect(typeof updated.statusHistory.at(-1)?.at).toBe("string");
      }

      const persisted = await OrderModel.findById(order.id).lean();
      expect(persisted?.status).toBe("delivered");
      expect(persisted?.paymentStatus).toBe("paid");
      expect(persisted?.statusHistory.map((event) => event.status)).toEqual([
        "pending",
        "confirmed",
        "processing",
        "ready_for_delivery",
        "out_for_delivery",
        "delivered",
      ]);
      expect(persisted?.statusHistory.at(-1)?.by?.toString()).toBe(manager._id.toString());
      expect(await TransactionModel.countDocuments({})).toBe(0);

      const terminal = await patchStatus(cookies, order.id, { status: "cancelled" }).expect(409);
      expect(terminal.body.error.code).toBe("INVALID_ORDER_STATUS_TRANSITION");
      expect(terminal.body.error.details).toEqual({
        from: "delivered",
        to: "cancelled",
        allowedNext: [],
      });
    });

    it.each([
      { from: "pending", to: "processing", allowedNext: ["confirmed", "cancelled"] },
      { from: "pending", to: "delivered", allowedNext: ["confirmed", "cancelled"] },
      { from: "pending", to: "pending", allowedNext: ["confirmed", "cancelled"] },
      { from: "confirmed", to: "pending", allowedNext: ["processing", "cancelled"] },
      {
        from: "confirmed",
        to: "ready_for_delivery",
        allowedNext: ["processing", "cancelled"],
      },
      { from: "processing", to: "confirmed", allowedNext: ["ready_for_delivery"] },
      { from: "processing", to: "cancelled", allowedNext: ["ready_for_delivery"] },
      { from: "processing", to: "delivered", allowedNext: ["ready_for_delivery"] },
      {
        from: "ready_for_delivery",
        to: "processing",
        allowedNext: ["out_for_delivery"],
      },
      {
        from: "ready_for_delivery",
        to: "cancelled",
        allowedNext: ["out_for_delivery"],
      },
      { from: "ready_for_delivery", to: "delivered", allowedNext: ["out_for_delivery"] },
      { from: "out_for_delivery", to: "cancelled", allowedNext: ["delivered"] },
      { from: "out_for_delivery", to: "processing", allowedNext: ["delivered"] },
      {
        from: "out_for_delivery",
        to: "ready_for_delivery",
        allowedNext: ["delivered"],
      },
      { from: "delivered", to: "cancelled", allowedNext: [] },
      { from: "delivered", to: "pending", allowedNext: [] },
      { from: "cancelled", to: "confirmed", allowedNext: [] },
      { from: "cancelled", to: "cancelled", allowedNext: [] },
    ] as Array<{ from: OrderStatus; to: OrderStatus; allowedNext: OrderStatus[] }>)(
      "rejects invalid transition $from → $to",
      async ({ from, to, allowedNext }) => {
        const { cookies, store } = await createManagerContext(app);
        const category = await createCategory({ slug: "pantry" });
        const label = `${from}-${to}`.replace(/_/g, "-");
        const product = await createProduct({
          slug: `invalid-${label}`,
          store: store._id,
          category: category._id,
        });
        const customer = await createUserDirect({ email: `invalid-${label}@example.com` });
        const order = await createOrderDirect({
          store: store._id,
          customer: customer._id,
          product: product._id,
          status: from,
        });

        const response = await patchStatus(cookies, order.id, { status: to }).expect(409);
        expect(response.body).toEqual({
          success: false,
          error: {
            code: "INVALID_ORDER_STATUS_TRANSITION",
            message: `Order status cannot change from ${from} to ${to}.`,
            details: { from, to, allowedNext },
          },
        });

        const persisted = await OrderModel.findById(order.id).lean();
        expect(persisted?.status).toBe(from);
        expect(persisted?.statusHistory).toHaveLength(1);
      },
    );

    it("validates status transition payloads", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "validation-order-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "validation-order@example.com" });
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
      });

      const invalidBodies: Array<{ body: Record<string, unknown>; path: string }> = [
        { body: {}, path: "status" },
        { body: { status: "shipped" }, path: "status" },
        { body: { status: 1 }, path: "status" },
        { body: { status: "confirmed", note: 123 }, path: "note" },
        { body: { status: "confirmed", note: "n".repeat(301) }, path: "note" },
      ];

      for (const testCase of invalidBodies) {
        const response = await patchStatus(cookies, order.id, testCase.body).expect(422);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
        const paths = (
          response.body.error.details.issues as Array<{ path: string }>
        ).map((issue) => issue.path);
        expect(paths).toContain(testCase.path);
      }

      const persisted = await OrderModel.findById(order.id).lean();
      expect(persisted?.status).toBe("pending");
    });
  });

  describe("cancellation", () => {
    it("cancels a pending COD order, restores stock exactly once and records a default note", async () => {
      const { cookies, store, manager } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "cancel-cod-product",
        store: store._id,
        category: category._id,
        stock: 12,
      });
      const customer = await createUserDirect({ email: "cancel-cod@example.com" });
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        quantity: 3,
        status: "pending",
        paymentMethod: "cod",
      });

      const response = await patchStatus(cookies, order.id, { status: "cancelled" }).expect(200);
      const cancelled = response.body.data.order as {
        status: string;
        paymentStatus: string;
        cancelledBy: string | null;
        cancelReason: string | null;
        statusHistory: Array<{ status: string; by: string | null; note: string | null }>;
      };

      expect(cancelled).toMatchObject({
        status: "cancelled",
        paymentStatus: "unpaid",
        cancelledBy: manager._id.toString(),
        cancelReason: null,
      });
      expect(cancelled.statusHistory).toHaveLength(2);
      expect(cancelled.statusHistory.at(-1)).toMatchObject({
        status: "cancelled",
        by: manager._id.toString(),
        note: "Cancelled by store manager.",
      });

      expect((await ProductModel.findById(product._id).lean())?.stock).toBe(15);

      const second = await patchStatus(cookies, order.id, {
        status: "cancelled",
        note: "Trying again",
      }).expect(409);
      expect(second.body.error.code).toBe("INVALID_ORDER_STATUS_TRANSITION");
      expect(second.body.error.details).toEqual({
        from: "cancelled",
        to: "cancelled",
        allowedNext: [],
      });
      expect((await ProductModel.findById(product._id).lean())?.stock).toBe(15);

      const persisted = await OrderModel.findById(order.id).lean();
      expect(persisted?.cancelReason).toBeNull();
      expect(persisted?.statusHistory).toHaveLength(2);
    });

    it("cancels a confirmed online order with an unpaid payment, records the note and closes the payment", async () => {
      const { cookies, store, manager } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "cancel-online-product",
        store: store._id,
        category: category._id,
        stock: 8,
      });
      const customer = await createUserDirect({ email: "cancel-online@example.com" });
      const checkoutGroup = randomUUID();
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        checkoutGroup,
        quantity: 2,
        status: "confirmed",
        paymentMethod: "sslcommerz",
        paymentStatus: "unpaid",
      });
      const payment = await createPaymentDirect({
        checkoutGroup,
        customer: customer._id,
        method: "sslcommerz",
        status: "pending",
        amount: order.total,
      });
      const note = "Customer requested cancellation";

      const response = await patchStatus(cookies, order.id, {
        status: "cancelled",
        note,
      }).expect(200);
      expect(response.body.data.order).toMatchObject({
        status: "cancelled",
        paymentStatus: "failed",
        cancelledBy: manager._id.toString(),
        cancelReason: note,
      });
      expect(response.body.data.order.statusHistory.at(-1)).toMatchObject({
        status: "cancelled",
        by: manager._id.toString(),
        note,
      });

      expect((await ProductModel.findById(product._id).lean())?.stock).toBe(10);

      const persistedPayment = await PaymentModel.findById(payment._id).lean();
      expect(persistedPayment).toMatchObject({
        status: "cancelled",
        failureReason: note,
        paidAt: null,
      });

      const transaction = await TransactionModel.findOne({
        transactionId: `${payment.paymentNumber}-CANCELLED`,
      }).lean();
      expect(transaction).toMatchObject({
        payment: payment._id,
        checkoutGroup,
        orderNumbers: [order.orderNumber],
        customer: customer._id,
        amount: order.total,
        method: "sslcommerz",
        status: "cancelled",
        providerStatus: "manager_cancelled",
        rawMeta: { reason: note },
      });
      expect(transaction?.occurredAt).toBeInstanceOf(Date);
      expect(await TransactionModel.countDocuments({})).toBe(1);
    });

    it("marks a paid online order as refund_pending without touching the captured payment", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "refund-pending-product",
        store: store._id,
        category: category._id,
        stock: 5,
      });
      const customer = await createUserDirect({ email: "refund-pending@example.com" });
      const checkoutGroup = randomUUID();
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        checkoutGroup,
        quantity: 1,
        status: "pending",
        paymentMethod: "sslcommerz",
        paymentStatus: "paid",
      });
      const paidAt = new Date("2026-05-01T08:00:00.000Z");
      const payment = await createPaymentDirect({
        checkoutGroup,
        customer: customer._id,
        method: "sslcommerz",
        status: "paid",
        paidAt,
        amount: order.total,
      });

      const response = await patchStatus(cookies, order.id, {
        status: "cancelled",
      }).expect(200);
      expect(response.body.data.order).toMatchObject({
        status: "cancelled",
        paymentStatus: "refund_pending",
        cancelReason: null,
      });

      expect((await ProductModel.findById(product._id).lean())?.stock).toBe(6);

      const persistedPayment = await PaymentModel.findById(payment._id).lean();
      expect(persistedPayment).toMatchObject({
        status: "paid",
        paidAt,
        failureReason: null,
      });
      expect(await TransactionModel.countDocuments({})).toBe(0);
    });

    it("cancels a shared pending payment only after every active sibling order is cancelled", async () => {
      const managerOne = await createManagerContext(app, {
        email: "shared-one@example.com",
        storeSlug: "shared-store-one",
        storeFields: { name: "Shared Store One" },
      });
      const managerTwo = await createManagerContext(app, {
        email: "shared-two@example.com",
        storeSlug: "shared-store-two",
        storeFields: { name: "Shared Store Two" },
      });
      const category = await createCategory({ slug: "pantry" });
      const productOne = await createProduct({
        slug: "shared-product-one",
        store: managerOne.store._id,
        category: category._id,
        stock: 7,
      });
      const productTwo = await createProduct({
        slug: "shared-product-two",
        store: managerTwo.store._id,
        category: category._id,
        stock: 7,
      });
      const customer = await createUserDirect({ email: "shared-customer@example.com" });
      const checkoutGroup = randomUUID();
      const orderOne = await createOrderDirect({
        store: managerOne.store._id,
        customer: customer._id,
        product: productOne._id,
        checkoutGroup,
        quantity: 3,
        status: "pending",
        paymentMethod: "sslcommerz",
        paymentStatus: "unpaid",
      });
      const orderTwo = await createOrderDirect({
        store: managerTwo.store._id,
        customer: customer._id,
        product: productTwo._id,
        checkoutGroup,
        quantity: 3,
        status: "pending",
        paymentMethod: "sslcommerz",
        paymentStatus: "unpaid",
      });
      const payment = await createPaymentDirect({
        checkoutGroup,
        customer: customer._id,
        method: "sslcommerz",
        status: "pending",
        amount: orderOne.total + orderTwo.total,
      });

      const firstNote = "Out of stock at store one";
      const first = await patchStatus(managerOne.cookies, orderOne.id, {
        status: "cancelled",
        note: firstNote,
      }).expect(200);
      expect(first.body.data.order.status).toBe("cancelled");

      expect((await PaymentModel.findById(payment._id).lean())?.status).toBe("pending");
      expect(await TransactionModel.countDocuments({})).toBe(0);
      expect((await ProductModel.findById(productOne._id).lean())?.stock).toBe(10);
      expect((await ProductModel.findById(productTwo._id).lean())?.stock).toBe(7);

      const secondNote = "Out of stock at store two";
      const second = await patchStatus(managerTwo.cookies, orderTwo.id, {
        status: "cancelled",
        note: secondNote,
      }).expect(200);
      expect(second.body.data.order.status).toBe("cancelled");

      const persistedPayment = await PaymentModel.findById(payment._id).lean();
      expect(persistedPayment).toMatchObject({
        status: "cancelled",
        failureReason: secondNote,
      });
      expect((await ProductModel.findById(productTwo._id).lean())?.stock).toBe(10);

      const transactions = await TransactionModel.find({}).lean();
      expect(transactions).toHaveLength(1);
      expect(transactions[0]).toMatchObject({
        transactionId: `${payment.paymentNumber}-CANCELLED`,
        payment: payment._id,
        checkoutGroup,
        customer: customer._id,
        amount: orderOne.total + orderTwo.total,
        method: "sslcommerz",
        status: "cancelled",
        providerStatus: "manager_cancelled",
        rawMeta: { reason: secondNote },
      });
      expect(transactions[0]?.orderNumbers).toEqual(
        expect.arrayContaining([orderOne.orderNumber, orderTwo.orderNumber]),
      );
      expect(transactions[0]?.orderNumbers).toHaveLength(2);
    });
  });

  describe("cash-on-delivery settlement", () => {
    it("marks a delivered COD order and its pending payment as paid with one ledger entry", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "cod-single-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "cod-single@example.com" });
      const checkoutGroup = randomUUID();
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        checkoutGroup,
        status: "pending",
        paymentMethod: "cod",
        paymentStatus: "unpaid",
      });
      const payment = await createPaymentDirect({
        checkoutGroup,
        customer: customer._id,
        method: "cod",
        status: "pending",
        amount: order.total,
      });

      for (const status of [
        "confirmed",
        "processing",
        "ready_for_delivery",
        "out_for_delivery",
      ] as const) {
        const response = await patchStatus(cookies, order.id, { status }).expect(200);
        expect(response.body.data.order).toMatchObject({ status, paymentStatus: "unpaid" });
        expect((await PaymentModel.findById(payment._id).lean())?.status).toBe("pending");
        expect(await TransactionModel.countDocuments({})).toBe(0);
      }

      const delivered = await patchStatus(cookies, order.id, { status: "delivered" }).expect(200);
      expect(delivered.body.data.order).toMatchObject({
        status: "delivered",
        paymentStatus: "paid",
      });

      const persistedPayment = await PaymentModel.findById(payment._id).lean();
      expect(persistedPayment).toMatchObject({
        status: "paid",
        failureReason: null,
      });
      expect(persistedPayment?.paidAt).toBeInstanceOf(Date);

      const transactions = await TransactionModel.find({}).lean();
      expect(transactions).toHaveLength(1);
      expect(transactions[0]).toMatchObject({
        transactionId: `${payment.paymentNumber}-COD-COLLECTED`,
        payment: payment._id,
        checkoutGroup,
        orderNumbers: [order.orderNumber],
        customer: customer._id,
        amount: order.total,
        method: "cod",
        status: "success",
        providerStatus: "cash_on_delivery_collected",
        rawMeta: null,
      });
      expect(transactions[0]?.occurredAt).toBeInstanceOf(Date);
    });

    it("settles a delivered COD order as paid even when no payment document exists", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "cod-no-payment-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "cod-no-payment@example.com" });
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        status: "out_for_delivery",
        paymentMethod: "cod",
        paymentStatus: "unpaid",
      });

      const response = await patchStatus(cookies, order.id, { status: "delivered" }).expect(200);
      expect(response.body.data.order).toMatchObject({
        status: "delivered",
        paymentStatus: "paid",
      });
      expect(await TransactionModel.countDocuments({})).toBe(0);
    });

    it("settles a shared COD payment only after every sibling order is delivered", async () => {
      const managerOne = await createManagerContext(app, {
        email: "cod-shared-one@example.com",
        storeSlug: "cod-shared-store-one",
      });
      const managerTwo = await createManagerContext(app, {
        email: "cod-shared-two@example.com",
        storeSlug: "cod-shared-store-two",
      });
      const category = await createCategory({ slug: "pantry" });
      const productOne = await createProduct({
        slug: "cod-shared-product-one",
        store: managerOne.store._id,
        category: category._id,
      });
      const productTwo = await createProduct({
        slug: "cod-shared-product-two",
        store: managerTwo.store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "cod-shared@example.com" });
      const checkoutGroup = randomUUID();
      const orderOne = await createOrderDirect({
        store: managerOne.store._id,
        customer: customer._id,
        product: productOne._id,
        checkoutGroup,
        status: "out_for_delivery",
        paymentMethod: "cod",
        paymentStatus: "unpaid",
      });
      const orderTwo = await createOrderDirect({
        store: managerTwo.store._id,
        customer: customer._id,
        product: productTwo._id,
        checkoutGroup,
        status: "out_for_delivery",
        paymentMethod: "cod",
        paymentStatus: "unpaid",
      });
      const payment = await createPaymentDirect({
        checkoutGroup,
        customer: customer._id,
        method: "cod",
        status: "pending",
        amount: orderOne.total + orderTwo.total,
      });

      const first = await patchStatus(managerOne.cookies, orderOne.id, {
        status: "delivered",
      }).expect(200);
      expect(first.body.data.order).toMatchObject({
        status: "delivered",
        paymentStatus: "paid",
      });
      expect((await PaymentModel.findById(payment._id).lean())?.status).toBe("pending");
      expect(await TransactionModel.countDocuments({})).toBe(0);

      const second = await patchStatus(managerTwo.cookies, orderTwo.id, {
        status: "delivered",
      }).expect(200);
      expect(second.body.data.order).toMatchObject({
        status: "delivered",
        paymentStatus: "paid",
      });

      const persistedPayment = await PaymentModel.findById(payment._id).lean();
      expect(persistedPayment).toMatchObject({ status: "paid", failureReason: null });
      expect(persistedPayment?.paidAt).toBeInstanceOf(Date);

      const transactions = await TransactionModel.find({}).lean();
      expect(transactions).toHaveLength(1);
      expect(transactions[0]).toMatchObject({
        transactionId: `${payment.paymentNumber}-COD-COLLECTED`,
        payment: payment._id,
        checkoutGroup,
        customer: customer._id,
        amount: orderOne.total + orderTwo.total,
        method: "cod",
        status: "success",
        providerStatus: "cash_on_delivery_collected",
        rawMeta: null,
      });
      expect(transactions[0]?.orderNumbers).toEqual(
        expect.arrayContaining([orderOne.orderNumber, orderTwo.orderNumber]),
      );
      expect(transactions[0]?.orderNumbers).toHaveLength(2);
    });

    it("leaves a shared COD payment pending when a cancelled sibling is in the checkout group", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "cod-mixed-product",
        store: store._id,
        category: category._id,
        stock: 10,
      });
      const customer = await createUserDirect({ email: "cod-mixed@example.com" });
      const checkoutGroup = randomUUID();
      const cancelledOrder = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        checkoutGroup,
        status: "pending",
        paymentMethod: "cod",
        paymentStatus: "unpaid",
      });
      const deliveredOrder = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        checkoutGroup,
        status: "out_for_delivery",
        paymentMethod: "cod",
        paymentStatus: "unpaid",
      });
      const payment = await createPaymentDirect({
        checkoutGroup,
        customer: customer._id,
        method: "cod",
        status: "pending",
        amount: cancelledOrder.total + deliveredOrder.total,
      });

      await patchStatus(cookies, cancelledOrder.id, { status: "cancelled" }).expect(200);
      expect((await PaymentModel.findById(payment._id).lean())?.status).toBe("pending");

      const delivered = await patchStatus(cookies, deliveredOrder.id, {
        status: "delivered",
      }).expect(200);
      expect(delivered.body.data.order).toMatchObject({
        status: "delivered",
        paymentStatus: "paid",
      });

      // Mixed delivered + cancelled groups remain pending until Phase 7 payment
      // reconciliation; the order itself is settled.
      expect((await PaymentModel.findById(payment._id).lean())?.status).toBe("pending");
      expect(await TransactionModel.countDocuments({})).toBe(0);
    });

    it("does not alter an online paid payment when an online order is delivered", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      const product = await createProduct({
        slug: "online-delivered-product",
        store: store._id,
        category: category._id,
      });
      const customer = await createUserDirect({ email: "online-delivered@example.com" });
      const checkoutGroup = randomUUID();
      const order = await createOrderDirect({
        store: store._id,
        customer: customer._id,
        product: product._id,
        checkoutGroup,
        status: "out_for_delivery",
        paymentMethod: "sslcommerz",
        paymentStatus: "paid",
      });
      const payment = await createPaymentDirect({
        checkoutGroup,
        customer: customer._id,
        method: "sslcommerz",
        status: "paid",
        paidAt: new Date("2026-06-01T00:00:00.000Z"),
        amount: order.total,
      });

      const response = await patchStatus(cookies, order.id, { status: "delivered" }).expect(200);
      expect(response.body.data.order).toMatchObject({
        status: "delivered",
        paymentStatus: "paid",
      });
      expect((await PaymentModel.findById(payment._id).lean())?.status).toBe("paid");
      expect(await TransactionModel.countDocuments({})).toBe(0);
    });
  });
});
