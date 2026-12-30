import { randomBytes, randomUUID } from "node:crypto";

import type { HydratedDocument } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { CategoryModel } from "../../src/modules/categories/category.model.js";
import { OrderModel, type Order, type OrderStatus } from "../../src/modules/orders/order.model.js";
import { PaymentModel } from "../../src/modules/payments/payment.model.js";
import { TransactionModel, type TransactionStatus } from "../../src/modules/payments/transaction.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { StoreModel } from "../../src/modules/stores/store.model.js";
import {
  createUserDirect,
  createUserWithSession,
  type CookieJar,
} from "../helpers/auth.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import { defaultDeliveryAddress } from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const app = createApp();

function asAdmin(jar: CookieJar) {
  return {
    get: (path: string) => request(app).get(path).set("Cookie", cookieHeader(jar)),
    post: (path: string, body: Record<string, unknown>) =>
      request(app).post(path).set("Cookie", cookieHeader(jar)).send(body),
    patch: (path: string, body: Record<string, unknown>) =>
      request(app).patch(path).set("Cookie", cookieHeader(jar)).send(body),
    delete: (path: string) => request(app).delete(path).set("Cookie", cookieHeader(jar)),
  };
}

function cookieHeader(jar: CookieJar): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("; ");
}

async function createAdmin(): Promise<CookieJar> {
  const { cookies } = await createUserWithSession(app, {
    name: "Admin User",
    email: `admin-${randomBytes(4).toString("hex")}@example.com`,
    role: "admin",
  });
  return cookies;
}

async function seedOrder(input: {
  customer: string;
  store: string;
  product: string;
  status?: OrderStatus;
  total?: number;
  createdAt: Date;
  orderNumber?: string;
}): Promise<HydratedDocument<Order>> {
  const createdAt = input.createdAt;
  const doc = await OrderModel.create({
    orderNumber: input.orderNumber ?? `ORD-${randomBytes(5).toString("hex").toUpperCase()}`,
    checkoutGroup: randomUUID(),
    customer: input.customer,
    store: input.store,
    items: [
      {
        product: input.product,
        name: "Analytics Product",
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
    total: input.total ?? 26000,
    deliveryAddress: defaultDeliveryAddress(),
    paymentMethod: "cod",
    paymentStatus: input.status === "delivered" ? "paid" : "unpaid",
    status: input.status ?? "pending",
    statusHistory: [{ status: input.status ?? "pending", at: createdAt, by: input.customer, note: null }],
  });
  await OrderModel.collection.updateOne(
    { _id: doc._id },
    { $set: { createdAt, updatedAt: createdAt } },
  );
  return doc;
}

async function seedTransaction(input: {
  customer: string;
  amount: number;
  method: "cod" | "sslcommerz";
  status: TransactionStatus;
  transactionId: string;
  orderNumbers?: string[];
  occurredAt?: Date;
}) {
  const checkoutGroup = randomUUID();
  const payment = await PaymentModel.create({
    paymentNumber: `PAY-${randomBytes(4).toString("hex").toUpperCase()}`,
    checkoutGroup,
    customer: input.customer,
    method: input.method,
    provider: input.method === "cod" ? "cod" : "sslcommerz",
    amount: input.amount,
    status: "pending",
  });
  return TransactionModel.create({
    payment: payment._id,
    checkoutGroup,
    orderNumbers: input.orderNumbers ?? [],
    customer: input.customer,
    transactionId: input.transactionId,
    amount: input.amount,
    method: input.method,
    status: input.status,
    providerStatus: input.status === "success" ? "VALIDATED" : null,
    occurredAt: input.occurredAt ?? new Date(),
  });
}

describe("admin RBAC", () => {
  beforeAll(async () => {
    await connectTestDatabase("admin_tools_rbac");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("requires an authenticated admin for every admin tools endpoint", async () => {
    const endpoints: Array<[string, string]> = [
      ["get", "/api/admin/overview"],
      ["get", "/api/admin/analytics"],
      ["get", "/api/admin/stores"],
      ["get", "/api/admin/stores/507f1f77bcf86cd799439011"],
      ["post", "/api/admin/stores"],
      ["patch", "/api/admin/stores/507f1f77bcf86cd799439011"],
      ["delete", "/api/admin/stores/507f1f77bcf86cd799439011"],
      ["get", "/api/admin/categories"],
      ["get", "/api/admin/categories/507f1f77bcf86cd799439011"],
      ["post", "/api/admin/categories"],
      ["patch", "/api/admin/categories/507f1f77bcf86cd799439011"],
      ["delete", "/api/admin/categories/507f1f77bcf86cd799439011"],
      ["get", "/api/admin/transactions"],
    ];

    for (const [method, path] of endpoints) {
      const guest = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method]!(path);
      expect(guest.status, `${method.toUpperCase()} ${path} guest`).toBe(401);
    }

    const { cookies: customerJar } = await createUserWithSession(app, { email: "customer-rbac@example.com" });
    const { cookies: managerJar } = await createUserWithSession(app, {
      email: "manager-rbac@example.com",
      role: "manager",
      status: "active",
    });
    for (const jar of [customerJar, managerJar]) {
      const response = await request(app)
        .get("/api/admin/overview")
        .set("Cookie", cookieHeader(jar))
        .expect(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    }

    const adminJar = await createAdmin();
    await request(app).get("/api/admin/overview").set("Cookie", cookieHeader(adminJar)).expect(200);
  });
});

describe("admin overview and analytics", () => {
  beforeAll(async () => {
    await connectTestDatabase("admin_tools_overview");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("returns platform counts and recent orders in the overview", async () => {
    const admin = asAdmin(await createAdmin());
    const customer = await createUserDirect({ name: "Karim Customer", email: "karim@example.com" });
    await createUserDirect({ name: "Inactive Customer", email: "inactive@example.com", status: "inactive" });
    await createUserDirect({ name: "Pending Manager", email: "pending-m@example.com", role: "manager", status: "pending" });
    const activeManager = await createUserDirect({ name: "Active Manager", email: "active-m@example.com", role: "manager", status: "active" });
    await createUserDirect({ name: "Inactive Manager", email: "inactive-m@example.com", role: "manager", status: "inactive" });

    const category = await createCategory({ slug: "vegetables", name: "Vegetables" });
    await createCategory({ slug: "inactive-cat", name: "Inactive Category", isActive: false });
    const store = await createStore({ slug: "shonali", name: "Shonali Bazar", manager: activeManager._id });
    const hiddenStore = await createStore({ slug: "hidden", name: "Hidden Store", isActive: false });

    const product = await createProduct({
      slug: "tomatoes",
      name: "Fresh Tomatoes",
      store: store._id,
      category: category._id,
      stock: 4,
      lowStockThreshold: 5,
      regularPrice: 10000,
    });
    await createProduct({ slug: "low-stock", store: store._id, category: category._id, stock: 5, lowStockThreshold: 5 });
    await createProduct({ slug: "out-of-stock", store: store._id, category: category._id, stock: 0 });
    await createProduct({ slug: "inactive", store: hiddenStore._id, category: category._id, isActive: false });

    const now = new Date();
    const delivered = await seedOrder({
      customer: customer._id.toString(),
      store: store._id.toString(),
      product: product._id.toString(),
      status: "delivered",
      total: 32000,
      createdAt: now,
      orderNumber: "ORD-DELIVERED",
    });
    await seedOrder({
      customer: customer._id.toString(),
      store: store._id.toString(),
      product: product._id.toString(),
      status: "pending",
      total: 15000,
      createdAt: new Date(now.getTime() - 1000),
    });
    await seedOrder({
      customer: customer._id.toString(),
      store: store._id.toString(),
      product: product._id.toString(),
      status: "cancelled",
      total: 9000,
      createdAt: new Date(now.getTime() - 2000),
    });
    await seedTransaction({
      customer: customer._id.toString(),
      amount: 32000,
      method: "cod",
      status: "success",
      transactionId: "TXN-SUCCESS",
    });
    await seedTransaction({
      customer: customer._id.toString(),
      amount: 9000,
      method: "sslcommerz",
      status: "failed",
      transactionId: "TXN-FAILED",
    });

    const response = await admin.get("/api/admin/overview").expect(200);
    const overview = response.body.data.overview;
    expect(overview).toMatchObject({
      totalCustomers: 2,
      activeCustomers: 1,
      pendingManagers: 1,
      activeManagers: 1,
      totalManagers: 3,
      totalStores: 2,
      activeStores: 1,
      totalCategories: 2,
      activeCategories: 1,
      totalProducts: 4,
      activeProducts: 3,
      lowStockProducts: 2,
      outOfStockProducts: 1,
      totalOrders: 3,
      pendingOrders: 1,
      deliveredOrders: 1,
      cancelledOrders: 1,
      totalRevenue: 32000,
      totalTransactions: 2,
      successfulTransactions: 1,
    });
    expect(overview.recentOrders).toHaveLength(3);
    expect(overview.recentOrders[0]).toMatchObject({
      id: delivered._id.toString(),
      orderNumber: "ORD-DELIVERED",
      storeName: "Shonali Bazar",
      customerName: "Karim Customer",
      total: 32000,
      status: "delivered",
    });
  });

  it("aggregates analytics over the requested range with statuses, stores and top products", async () => {
    const admin = asAdmin(await createAdmin());
    const customer = await createUserDirect({ name: "Analytics Customer", email: "analytics@example.com" });
    const category = await createCategory({ slug: "grocery" });
    const storeA = await createStore({ slug: "store-a", name: "Store A" });
    const storeB = await createStore({ slug: "store-b", name: "Store B" });
    const productA = await createProduct({
      slug: "product-a",
      name: "Product A",
      store: storeA._id,
      category: category._id,
      regularPrice: 10000,
    });
    const productB = await createProduct({
      slug: "product-b",
      name: "Product B",
      store: storeB._id,
      category: category._id,
      regularPrice: 5000,
    });

    const now = new Date();
    const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    await seedOrder({
      customer: customer._id.toString(),
      store: storeA._id.toString(),
      product: productA._id.toString(),
      status: "delivered",
      total: 40000,
      createdAt: now,
    });
    await seedOrder({
      customer: customer._id.toString(),
      store: storeB._id.toString(),
      product: productB._id.toString(),
      status: "delivered",
      total: 12000,
      createdAt: twoDaysAgo,
    });
    await seedOrder({
      customer: customer._id.toString(),
      store: storeA._id.toString(),
      product: productA._id.toString(),
      status: "pending",
      total: 30000,
      createdAt: now,
    });
    // Outside the requested 7-day window: excluded from salesByDay.
    await seedOrder({
      customer: customer._id.toString(),
      store: storeA._id.toString(),
      product: productA._id.toString(),
      status: "delivered",
      total: 99000,
      createdAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
    });

    const response = await admin.get("/api/admin/analytics?days=7").expect(200);
    const analytics = response.body.data.analytics;
    expect(analytics.range.days).toBe(7);
    expect(analytics.salesByDay).toHaveLength(7);
    expect(analytics.salesByDay.reduce((sum: number, day: { revenue: number }) => sum + day.revenue, 0)).toBe(52000);
    expect(analytics.salesByDay.reduce((sum: number, day: { orders: number }) => sum + day.orders, 0)).toBe(3);
    expect(analytics.ordersByStatus).toHaveLength(7);
    expect(analytics.ordersByStatus.find((row: { status: string }) => row.status === "delivered")).toMatchObject({ count: 3 });
    expect(analytics.ordersByStatus.find((row: { status: string }) => row.status === "pending")).toMatchObject({ count: 1 });
    expect(analytics.revenueByStore[0]).toMatchObject({ storeId: storeA._id.toString(), name: "Store A", revenue: 139000, orders: 2 });
    expect(analytics.revenueByStore[1]).toMatchObject({ storeId: storeB._id.toString(), name: "Store B", revenue: 12000, orders: 1 });
    expect(analytics.topProducts[0]).toMatchObject({ name: "Analytics Product", quantity: 4, revenue: 40000 });

    const defaultRange = await admin.get("/api/admin/analytics").expect(200);
    expect(defaultRange.body.data.analytics.range.days).toBe(14);
    expect(defaultRange.body.data.analytics.salesByDay).toHaveLength(14);

    const invalid = await admin.get("/api/admin/analytics?days=3").expect(422);
    expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("admin store management", () => {
  let admin: ReturnType<typeof asAdmin>;
  let adminJar: CookieJar;

  beforeAll(async () => {
    await connectTestDatabase("admin_tools_stores");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    adminJar = await createAdmin();
    admin = asAdmin(adminJar);
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  function storePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      name: "Green Grocer",
      slug: "green-grocer",
      description: "Fresh neighbourhood groceries.",
      address: "House 10, Road 4, Banani, Dhaka 1213",
      phone: "+880 1711-223344",
      openingHours: "Daily 8:00 AM - 10:00 PM",
      isActive: true,
      ...overrides,
    };
  }

  it("creates, lists, reads, updates and deletes stores with manager assignments", async () => {
    const activeManager = await createUserDirect({
      name: "Manager One",
      email: "manager-one@example.com",
      role: "manager",
      status: "active",
    });
    const pendingManager = await createUserDirect({
      name: "Pending Manager",
      email: "pending-manager@example.com",
      role: "manager",
      status: "pending",
    });
    const secondManager = await createUserDirect({
      name: "Manager Two",
      email: "manager-two@example.com",
      role: "manager",
      status: "active",
    });

    const created = await admin
      .post("/api/admin/stores", storePayload({ managerId: activeManager._id.toString() }))
      .expect(201);
    const store = created.body.data.store;
    expect(store).toMatchObject({
      name: "Green Grocer",
      slug: "green-grocer",
      isActive: true,
      manager: { id: activeManager._id.toString(), name: "Manager One", email: "manager-one@example.com", status: "active" },
      productCount: 0,
      activeProductCount: 0,
      orderCount: 0,
    });

    const duplicateSlug = await admin.post("/api/admin/stores", storePayload()).expect(409);
    expect(duplicateSlug.body.error.code).toBe("SLUG_TAKEN");

    const pendingAssignment = await admin
      .post("/api/admin/stores", storePayload({ slug: "pending-store", managerId: pendingManager._id.toString() }))
      .expect(409);
    expect(pendingAssignment.body.error.code).toBe("MANAGER_NOT_ACTIVE");

    const busyAssignment = await admin
      .post("/api/admin/stores", storePayload({ slug: "second-store", managerId: activeManager._id.toString() }))
      .expect(409);
    expect(busyAssignment.body.error.code).toBe("MANAGER_ALREADY_ASSIGNED");

    const unknownManager = await admin
      .post("/api/admin/stores", storePayload({ slug: "unknown-manager-store", managerId: "507f1f77bcf86cd799439011" }))
      .expect(404);
    expect(unknownManager.body.error.code).toBe("MANAGER_NOT_FOUND");

    const invalidPayload = await admin
      .post("/api/admin/stores", storePayload({ slug: "Bad Slug", logoUrl: "ftp://example.com/logo.png" }))
      .expect(422);
    expect(invalidPayload.body.error.code).toBe("VALIDATION_ERROR");

    const second = await admin
      .post("/api/admin/stores", storePayload({ name: "Second Store", slug: "second-store", isActive: false }))
      .expect(201);
    await admin
      .get(`/api/admin/stores/${store.id}`)
      .expect(200)
      .expect((response) => {
        expect(response.body.data.store.id).toBe(store.id);
      });
    await admin.get("/api/admin/stores/507f1f77bcf86cd799439011").expect(404);
    await admin.get("/api/admin/stores/not-an-id").expect(422);

    const all = await admin.get("/api/admin/stores?limit=1&page=1").expect(200);
    expect(all.body.data.stores).toHaveLength(1);
    expect(all.body.meta).toMatchObject({ page: 1, limit: 1, total: 2, totalPages: 2 });

    const inactive = await admin.get("/api/admin/stores?status=inactive").expect(200);
    expect(inactive.body.data.stores.map((row: { id: string }) => row.id)).toEqual([second.body.data.store.id]);

    const searched = await admin.get("/api/admin/stores?search=green").expect(200);
    expect(searched.body.data.stores.map((row: { slug: string }) => row.slug)).toEqual(["green-grocer"]);

    const updated = await admin
      .patch(`/api/admin/stores/${store.id}`, {
        name: "Green Grocer Renamed",
        isActive: false,
        managerId: secondManager._id.toString(),
        description: "",
      })
      .expect(200);
    expect(updated.body.data.store).toMatchObject({
      name: "Green Grocer Renamed",
      isActive: false,
      description: null,
      manager: { id: secondManager._id.toString() },
    });

    const missingManager = await admin
      .patch(`/api/admin/stores/${store.id}`, { managerId: "507f1f77bcf86cd799439011" })
      .expect(404);
    expect(missingManager.body.error.code).toBe("MANAGER_NOT_FOUND");

    const assignedElsewhere = await admin
      .post("/api/admin/stores", storePayload({ slug: "third-store", managerId: secondManager._id.toString() }))
      .expect(409);
    expect(assignedElsewhere.body.error.code).toBe("MANAGER_ALREADY_ASSIGNED");

    const unassigned = await admin
      .patch(`/api/admin/stores/${store.id}`, { managerId: null })
      .expect(200);
    expect(unassigned.body.data.store.manager).toBeNull();

    const slugConflict = await admin
      .patch(`/api/admin/stores/${store.id}`, { slug: "second-store" })
      .expect(409);
    expect(slugConflict.body.error.code).toBe("SLUG_TAKEN");

    const emptyUpdate = await admin.patch(`/api/admin/stores/${store.id}`, {}).expect(422);
    expect(emptyUpdate.body.error.code).toBe("VALIDATION_ERROR");

    const removed = await admin.delete(`/api/admin/stores/${store.id}`).expect(200);
    expect(removed.body.data).toEqual({ deleted: true, storeId: store.id });
    await admin.get(`/api/admin/stores/${store.id}`).expect(404);
    await admin.delete(`/api/admin/stores/${store.id}`).expect(404);
  });

  it("refuses to delete stores that still have products or orders", async () => {
    const category = await createCategory({ slug: "staples" });
    const storeWithProduct = await createStore({ slug: "store-with-product" });
    const product = await createProduct({
      slug: "rice",
      store: storeWithProduct._id,
      category: category._id,
    });
    const storeWithOrder = await createStore({ slug: "store-with-order" });
    const customer = await createUserDirect({ email: "order-owner@example.com" });
    const product2 = await createProduct({ slug: "dal", store: storeWithOrder._id, category: category._id });
    await seedOrder({
      customer: customer._id.toString(),
      store: storeWithOrder._id.toString(),
      product: product2._id.toString(),
      createdAt: new Date(),
    });

    const productBlocked = await admin.delete(`/api/admin/stores/${storeWithProduct._id.toString()}`).expect(409);
    expect(productBlocked.body.error.code).toBe("STORE_HAS_DEPENDENCIES");
    expect(productBlocked.body.error.details).toEqual({ productCount: 1, orderCount: 0 });

    const orderBlocked = await admin.delete(`/api/admin/stores/${storeWithOrder._id.toString()}`).expect(409);
    expect(orderBlocked.body.error.code).toBe("STORE_HAS_DEPENDENCIES");
    expect(orderBlocked.body.error.details).toEqual({ productCount: 1, orderCount: 1 });

    await ProductModel.deleteOne({ _id: product._id });
    await admin.delete(`/api/admin/stores/${storeWithProduct._id.toString()}`).expect(200);
    expect(await StoreModel.exists({ _id: storeWithOrder._id })).not.toBeNull();
  });
});

describe("admin category management", () => {
  let admin: ReturnType<typeof asAdmin>;

  beforeAll(async () => {
    await connectTestDatabase("admin_tools_categories");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    admin = asAdmin(await createAdmin());
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("creates, lists, updates and deletes categories with product guards", async () => {
    const first = await admin
      .post("/api/admin/categories", {
        name: "Fresh Vegetables",
        slug: "fresh-vegetables",
        description: "Leafy greens and seasonal vegetables.",
        icon: "carrot",
        sortOrder: 2,
      })
      .expect(201);
    const category = first.body.data.category;
    expect(category).toMatchObject({
      name: "Fresh Vegetables",
      slug: "fresh-vegetables",
      icon: "carrot",
      isActive: true,
      sortOrder: 2,
      productCount: 0,
    });

    await admin
      .post("/api/admin/categories", { name: "Fruits", slug: "fruits", sortOrder: 1 })
      .expect(201);

    const duplicate = await admin
      .post("/api/admin/categories", { name: "Duplicate", slug: "fresh-vegetables" })
      .expect(409);
    expect(duplicate.body.error.code).toBe("SLUG_TAKEN");

    const invalid = await admin
      .post("/api/admin/categories", { name: "A", slug: "bad slug", imageUrl: "javascript:alert(1)" })
      .expect(422);
    expect(invalid.body.error.code).toBe("VALIDATION_ERROR");

    const list = await admin.get("/api/admin/categories").expect(200);
    expect(list.body.data.categories.map((row: { slug: string }) => row.slug)).toEqual([
      "fruits",
      "fresh-vegetables",
    ]);

    const single = await admin.get(`/api/admin/categories/${category.id}`).expect(200);
    expect(single.body.data.category.slug).toBe("fresh-vegetables");
    await admin.get("/api/admin/categories/507f1f77bcf86cd799439011").expect(404);
    await admin.get("/api/admin/categories/nope").expect(422);

    const updated = await admin
      .patch(`/api/admin/categories/${category.id}`, {
        name: "Seasonal Vegetables",
        isActive: false,
        sortOrder: 0,
        imageUrl: "https://cdn.example.com/veg.jpg",
      })
      .expect(200);
    expect(updated.body.data.category).toMatchObject({
      name: "Seasonal Vegetables",
      isActive: false,
      sortOrder: 0,
      imageUrl: "https://cdn.example.com/veg.jpg",
    });

    const conflict = await admin
      .patch(`/api/admin/categories/${category.id}`, { slug: "fruits" })
      .expect(409);
    expect(conflict.body.error.code).toBe("SLUG_TAKEN");

    await admin.patch(`/api/admin/categories/${category.id}`, {}).expect(422);

    const store = await createStore({ slug: "category-store" });
    await createProduct({
      slug: "carrot",
      store: store._id,
      category: category.id,
    });
    const blocked = await admin.delete(`/api/admin/categories/${category.id}`).expect(409);
    expect(blocked.body.error.code).toBe("CATEGORY_HAS_PRODUCTS");
    expect(blocked.body.error.details).toEqual({ productCount: 1 });

    const withCount = await admin.get(`/api/admin/categories/${category.id}`).expect(200);
    expect(withCount.body.data.category.productCount).toBe(1);

    await ProductModel.deleteMany({ category: category.id });
    const removed = await admin.delete(`/api/admin/categories/${category.id}`).expect(200);
    expect(removed.body.data).toEqual({ deleted: true, categoryId: category.id });
    expect(await CategoryModel.exists({ _id: category.id })).toBeNull();
    await admin.delete(`/api/admin/categories/${category.id}`).expect(404);
  });
});

describe("admin transactions", () => {
  let admin: ReturnType<typeof asAdmin>;

  beforeAll(async () => {
    await connectTestDatabase("admin_tools_transactions");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    admin = asAdmin(await createAdmin());
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("lists the ledger with customer/payment summaries, filters and pagination", async () => {
    const karim = await createUserDirect({ name: "Karim Ahmed", email: "karim.tx@example.com" });
    const fatima = await createUserDirect({ name: "Fatima Noor", email: "fatima.tx@example.com" });
    const now = new Date();
    await seedTransaction({
      customer: karim._id.toString(),
      amount: 26000,
      method: "cod",
      status: "success",
      transactionId: "TXN-COD-001",
      orderNumbers: ["ORD-1001"],
      occurredAt: new Date(now.getTime() - 3000),
    });
    await seedTransaction({
      customer: fatima._id.toString(),
      amount: 45000,
      method: "sslcommerz",
      status: "failed",
      transactionId: "TXN-SSL-002",
      orderNumbers: ["ORD-1002"],
      occurredAt: new Date(now.getTime() - 2000),
    });
    const latest = await seedTransaction({
      customer: fatima._id.toString(),
      amount: 55000,
      method: "sslcommerz",
      status: "success",
      transactionId: "TXN-SSL-003",
      orderNumbers: ["ORD-1003", "ORD-1004"],
      occurredAt: now,
    });

    const all = await admin.get("/api/admin/transactions?limit=2&page=1").expect(200);
    expect(all.body.data.transactions).toHaveLength(2);
    expect(all.body.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPages: 2 });
    expect(all.body.data.transactions[0]).toMatchObject({
      id: latest._id.toString(),
      transactionId: "TXN-SSL-003",
      orderNumbers: ["ORD-1003", "ORD-1004"],
      customer: { id: fatima._id.toString(), name: "Fatima Noor", email: "fatima.tx@example.com" },
      amount: 55000,
      method: "sslcommerz",
      status: "success",
      providerStatus: "VALIDATED",
    });
    expect(typeof all.body.data.transactions[0].paymentNumber).toBe("string");

    const statusFilter = await admin.get("/api/admin/transactions?status=failed").expect(200);
    expect(statusFilter.body.data.transactions.map((row: { transactionId: string }) => row.transactionId)).toEqual([
      "TXN-SSL-002",
    ]);

    const methodFilter = await admin.get("/api/admin/transactions?method=cod").expect(200);
    expect(methodFilter.body.data.transactions.map((row: { transactionId: string }) => row.transactionId)).toEqual([
      "TXN-COD-001",
    ]);

    const customerSearch = await admin.get("/api/admin/transactions?search=Karim").expect(200);
    expect(customerSearch.body.data.transactions).toHaveLength(1);
    expect(customerSearch.body.data.transactions[0].transactionId).toBe("TXN-COD-001");

    const orderSearch = await admin.get("/api/admin/transactions?search=ORD-1004").expect(200);
    expect(orderSearch.body.data.transactions[0].transactionId).toBe("TXN-SSL-003");

    const txnSearch = await admin.get("/api/admin/transactions?search=TXN-SSL").expect(200);
    expect(txnSearch.body.data.transactions).toHaveLength(2);

    await admin.get("/api/admin/transactions?status=unknown").expect(422);
    await admin.get("/api/admin/transactions?method=bank").expect(422);
    await admin.get("/api/admin/transactions?limit=500").expect(422);
  });
});
