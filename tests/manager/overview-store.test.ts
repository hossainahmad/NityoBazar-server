import { randomBytes, randomUUID } from "node:crypto";

import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { OrderModel, type OrderStatus } from "../../src/modules/orders/order.model.js";
import { StoreModel } from "../../src/modules/stores/store.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import { createUserDirect, createUserWithSession } from "../helpers/auth.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import { defaultDeliveryAddress, authGet, authPatch } from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";
import { createManagerContext } from "../helpers/manager.js";

const app = createApp();

async function createOrderDirect(input: {
  customer: string;
  store: string;
  product: string;
  status: OrderStatus;
  createdAt: Date;
  total: number;
}) {
  const doc = await OrderModel.create({
    orderNumber: `ORD-MGR-${randomBytes(5).toString("hex").toUpperCase()}`,
    checkoutGroup: randomUUID(),
    customer: input.customer,
    store: input.store,
    items: [
      {
        product: input.product,
        name: "Order Snapshot Item",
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
    total: input.total,
    deliveryAddress: defaultDeliveryAddress(),
    paymentMethod: "cod",
    paymentStatus: "unpaid",
    status: input.status,
    statusHistory: [{ status: input.status, at: input.createdAt, by: input.customer, note: null }],
  });

  // Mongoose marks createdAt immutable, so bypass it with the raw driver.
  await OrderModel.collection.updateOne(
    { _id: doc._id },
    { $set: { createdAt: input.createdAt, updatedAt: input.createdAt } },
  );

  return doc;
}

describe("manager overview and store", () => {
  beforeAll(async () => {
    await connectTestDatabase("manager_overview_store");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("authorization and store assignment", () => {
    it("requires authentication on every manager route", async () => {
      const response = await request(app).get("/api/manager/overview").expect(401);
      expect(response.body).toEqual({
        success: false,
        error: { code: "UNAUTHENTICATED", message: "Authentication is required." },
      });

      await request(app).get("/api/manager/store").expect(401);
      await request(app).patch("/api/manager/store").send({ name: "Hacked" }).expect(401);
      await request(app).get("/api/manager/products").expect(401);
      await request(app).post("/api/manager/products").send({}).expect(401);
      await request(app).get("/api/manager/orders").expect(401);
      await request(app)
        .patch(`/api/manager/orders/${"a".repeat(24)}/status`)
        .send({ status: "confirmed" })
        .expect(401);
    });

    it.each(["customer", "admin"] as const)(
      "forbids %s accounts from the manager API",
      async (role) => {
        const { cookies } = await createUserWithSession(app, {
          email: `${role}-manager-api@example.com`,
          role,
        });

        for (const path of [
          "/api/manager/overview",
          "/api/manager/store",
          "/api/manager/products",
          "/api/manager/orders",
        ]) {
          const response = await authGet(app, cookies, path).expect(403);
          expect(response.body.error.code).toBe("FORBIDDEN");
        }

        const patchStore = await authPatch(app, cookies, "/api/manager/store", {
          name: "Not Allowed",
        }).expect(403);
        expect(patchStore.body.error.code).toBe("FORBIDDEN");
      },
    );

    it("returns MANAGER_STORE_NOT_FOUND when an active manager has no assigned store", async () => {
      const { cookies } = await createManagerContext(app, {
        email: "unassigned@example.com",
        assignStore: false,
      });

      for (const path of [
        "/api/manager/overview",
        "/api/manager/store",
        "/api/manager/products",
        "/api/manager/products?status=all",
        "/api/manager/orders",
      ]) {
        const response = await authGet(app, cookies, path).expect(404);
        expect(response.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");
      }

      const patchStore = await authPatch(app, cookies, "/api/manager/store", {
        name: "No Store",
      }).expect(404);
      expect(patchStore.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");
    });

    it("still allows an assigned manager to read an inactive store", async () => {
      const { cookies, store } = await createManagerContext(app, {
        storeFields: { isActive: false },
      });

      const response = await authGet(app, cookies, "/api/manager/store").expect(200);
      expect(response.body.data.store).toMatchObject({
        id: store._id.toString(),
        isActive: false,
      });
    });

    it("resolves the assigned store from MongoDB and never from the request", async () => {
      const first = await createManagerContext(app, {
        email: "first-manager@example.com",
        storeSlug: "first-store",
        storeFields: { name: "First Store" },
      });
      const second = await createManagerContext(app, {
        email: "second-manager@example.com",
        storeSlug: "second-store",
        storeFields: { name: "Second Store" },
      });

      const firstResponse = await authGet(app, first.cookies, "/api/manager/store").expect(200);
      expect(firstResponse.body.data.store.id).toBe(first.store._id.toString());
      expect(firstResponse.body.data.store.name).toBe("First Store");

      const secondResponse = await authGet(app, second.cookies, "/api/manager/store").expect(200);
      expect(secondResponse.body.data.store.id).toBe(second.store._id.toString());
      expect(secondResponse.body.data.store.name).toBe("Second Store");
    });
  });

  describe("GET /api/manager/overview", () => {
    it("returns zeroed statistics for an empty store", async () => {
      const { cookies, store } = await createManagerContext(app);

      const response = await authGet(app, cookies, "/api/manager/overview").expect(200);

      expect(response.body.data.overview).toEqual({
        totalProducts: 0,
        availableProducts: 0,
        lowStockProducts: 0,
        outOfStockProducts: 0,
        totalOrders: 0,
        pendingOrders: 0,
        completedOrders: 0,
        totalSales: 0,
        recentOrders: [],
      });
      expect(response.body.data.store).toMatchObject({
        id: store._id.toString(),
        productCount: 0,
        activeProductCount: 0,
        lowStockCount: 0,
        outOfStockCount: 0,
      });
    });

    it("aggregates product and order statistics scoped to the assigned store", async () => {
      const { cookies, store } = await createManagerContext(app);
      const otherStore = await createStore({ slug: "other-store", name: "Other Store" });
      const category = await createCategory({ slug: "vegetables", name: "Vegetables" });

      await createProduct({
        slug: "available-product",
        store: store._id,
        category: category._id,
        name: "Available Product",
        stock: 20,
        lowStockThreshold: 5,
      });
      await createProduct({
        slug: "low-product",
        store: store._id,
        category: category._id,
        name: "Low Product",
        stock: 3,
        lowStockThreshold: 5,
      });
      await createProduct({
        slug: "threshold-product",
        store: store._id,
        category: category._id,
        name: "Threshold Product",
        stock: 5,
        lowStockThreshold: 5,
      });
      await createProduct({
        slug: "out-product",
        store: store._id,
        category: category._id,
        name: "Out Product",
        stock: 0,
        lowStockThreshold: 5,
      });
      await createProduct({
        slug: "inactive-product",
        store: store._id,
        category: category._id,
        name: "Inactive Product",
        stock: 30,
        lowStockThreshold: 5,
        isActive: false,
      });
      const otherStoreProduct = await createProduct({
        slug: "other-store-product",
        store: otherStore._id,
        category: category._id,
        name: "Other Store Product",
        stock: 50,
      });

      const customer = await createUserDirect({ email: "overview-customer@example.com" });
      await UserModel.updateOne(
        { _id: customer._id },
        { $set: { phone: "+8801712345678", name: "Overview Customer" } },
      );
      const ownProduct = otherStoreProduct; // Any product reference is enough for snapshots.

      const baseTime = Date.parse("2026-02-01T00:00:00.000Z");
      const entries: Array<{ status: OrderStatus; total: number; store: string; customer: string }> = [
        { status: "pending", total: 16000, store: store._id.toString(), customer: customer._id.toString() },
        { status: "confirmed", total: 26000, store: store._id.toString(), customer: customer._id.toString() },
        { status: "processing", total: 36000, store: store._id.toString(), customer: customer._id.toString() },
        { status: "ready_for_delivery", total: 100, store: store._id.toString(), customer: customer._id.toString() },
        { status: "out_for_delivery", total: 200, store: store._id.toString(), customer: customer._id.toString() },
        { status: "delivered", total: 40000, store: store._id.toString(), customer: customer._id.toString() },
        { status: "delivered", total: 50000, store: store._id.toString(), customer: customer._id.toString() },
        { status: "cancelled", total: 70000, store: store._id.toString(), customer: customer._id.toString() },
        { status: "delivered", total: 900000, store: otherStore._id.toString(), customer: customer._id.toString() },
      ];

      for (const [index, entry] of entries.entries()) {
        await createOrderDirect({
          customer: entry.customer,
          store: entry.store,
          product: ownProduct._id.toString(),
          status: entry.status,
          createdAt: new Date(baseTime + index * 60_000),
          total: entry.total,
        });
      }

      const response = await authGet(app, cookies, "/api/manager/overview").expect(200);
      const { overview, store: storeSummary } = response.body.data;

      expect(overview).toMatchObject({
        totalProducts: 5,
        availableProducts: 3,
        lowStockProducts: 2,
        outOfStockProducts: 1,
        totalOrders: 8,
        pendingOrders: 1,
        completedOrders: 2,
        totalSales: 90000,
      });

      expect(storeSummary).toMatchObject({
        id: store._id.toString(),
        productCount: 5,
        activeProductCount: 4,
        lowStockCount: 2,
        outOfStockCount: 1,
      });

      expect(overview.recentOrders).toHaveLength(5);
      const recentOrderNumbers = (overview.recentOrders as Array<{ customer: unknown; store: { id: string } }>).map(
        (order) => order.store.id,
      );
      expect(recentOrderNumbers.every((storeId) => storeId === store._id.toString())).toBe(true);
      const newest = overview.recentOrders[0] as {
        orderNumber: string;
        customer: { id: string; name: string; email: string; phone: string | null };
        total: number;
      };
      expect(newest.total).toBe(70000);
      expect(newest.customer).toEqual({
        id: customer._id.toString(),
        name: "Overview Customer",
        email: "overview-customer@example.com",
        phone: "+8801712345678",
      });
    });
  });

  describe("GET /api/manager/store", () => {
    it("returns full store information with product counts", async () => {
      const { cookies, store } = await createManagerContext(app, {
        storeSlug: "fresh-bazar",
        storeFields: {
          name: "Fresh Bazar",
          description: "Neighbourhood grocery store.",
          logoUrl: "https://example.com/logo.png",
          coverUrl: "https://example.com/cover.jpg",
          address: "12 Green Road, Dhaka",
          phone: "+880 1711-222333",
          openingHours: "Daily · 8 AM – 10 PM",
        },
      });
      const category = await createCategory({ slug: "fruits" });
      await createProduct({
        slug: "mango",
        store: store._id,
        category: category._id,
        stock: 0,
        lowStockThreshold: 4,
      });

      const response = await authGet(app, cookies, "/api/manager/store").expect(200);
      expect(response.body.data.store).toMatchObject({
        id: store._id.toString(),
        name: "Fresh Bazar",
        slug: "fresh-bazar",
        description: "Neighbourhood grocery store.",
        logoUrl: "https://example.com/logo.png",
        coverUrl: "https://example.com/cover.jpg",
        address: "12 Green Road, Dhaka",
        phone: "+880 1711-222333",
        openingHours: "Daily · 8 AM – 10 PM",
        isActive: true,
        productCount: 1,
        activeProductCount: 1,
        lowStockCount: 0,
        outOfStockCount: 1,
      });
      expect(typeof response.body.data.store.createdAt).toBe("string");
      expect(typeof response.body.data.store.updatedAt).toBe("string");
    });
  });

  describe("PATCH /api/manager/store", () => {
    it("updates only the manager-editable store fields", async () => {
      const { cookies, store, manager } = await createManagerContext(app, {
        storeSlug: "editable-store",
        storeFields: { name: "Original Store", isActive: true },
      });

      const response = await authPatch(app, cookies, "/api/manager/store", {
        name: "Updated Store",
        description: "A brand new description.",
        logoUrl: "https://cdn.example.com/logo.png",
        coverUrl: "https://cdn.example.com/cover.png",
        address: "99 Updated Avenue, Dhaka",
        phone: "+880 1811-000111",
        openingHours: "Sat–Thu · 9 AM – 9 PM",
        slug: "hijacked-slug",
        isActive: false,
        manager: "a".repeat(24),
      }).expect(200);

      expect(response.body.data.store).toMatchObject({
        id: store._id.toString(),
        name: "Updated Store",
        slug: "editable-store",
        description: "A brand new description.",
        logoUrl: "https://cdn.example.com/logo.png",
        coverUrl: "https://cdn.example.com/cover.png",
        address: "99 Updated Avenue, Dhaka",
        phone: "+880 1811-000111",
        openingHours: "Sat–Thu · 9 AM – 9 PM",
        isActive: true,
      });

      const persisted = await StoreModel.findById(store._id).lean();
      expect(persisted).toMatchObject({
        name: "Updated Store",
        slug: "editable-store",
        isActive: true,
        manager: manager._id,
      });
    });

    it("supports partial updates and clears nullable fields with blank or null", async () => {
      const { cookies, store } = await createManagerContext(app, {
        storeFields: {
          name: "Nullable Store",
          description: "Existing description",
          logoUrl: "https://example.com/logo.png",
          coverUrl: "https://example.com/cover.png",
          openingHours: "Daily 9-5",
        },
      });

      const partial = await authPatch(app, cookies, "/api/manager/store", {
        name: "Renamed Store",
      }).expect(200);
      expect(partial.body.data.store).toMatchObject({
        name: "Renamed Store",
        description: "Existing description",
        logoUrl: "https://example.com/logo.png",
        openingHours: "Daily 9-5",
      });

      const cleared = await authPatch(app, cookies, "/api/manager/store", {
        description: "",
        logoUrl: "",
        coverUrl: null,
        openingHours: "   ",
      }).expect(200);
      expect(cleared.body.data.store).toMatchObject({
        description: null,
        logoUrl: null,
        coverUrl: null,
        openingHours: null,
      });

      const persisted = await StoreModel.findById(store._id).lean();
      expect(persisted?.description).toBeNull();
      expect(persisted?.logoUrl).toBeNull();
      expect(persisted?.coverUrl).toBeNull();
      expect(persisted?.openingHours).toBeNull();
    });

    it("rejects empty, invalid and unknown-only updates", async () => {
      const { cookies } = await createManagerContext(app);

      const empty = await authPatch(app, cookies, "/api/manager/store", {}).expect(422);
      expect(empty.body.error.code).toBe("VALIDATION_ERROR");
      expect(empty.body.error.details.issues[0].message).toContain("at least one");

      const unknownOnly = await authPatch(app, cookies, "/api/manager/store", {
        slug: "new-slug",
      }).expect(422);
      expect(unknownOnly.body.error.code).toBe("VALIDATION_ERROR");

      const invalid = await authPatch(app, cookies, "/api/manager/store", {
        name: "X",
        logoUrl: "javascript:alert(1)",
        phone: "abc",
        description: "d".repeat(1001),
      }).expect(422);
      expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
      const paths = (invalid.body.error.details.issues as Array<{ path: string }>).map(
        (issue) => issue.path,
      );
      expect(paths).toEqual(expect.arrayContaining(["name", "logoUrl", "phone", "description"]));
    });
  });
});
