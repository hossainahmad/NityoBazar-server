import { randomBytes, randomUUID } from "node:crypto";

import { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { CartModel } from "../../src/modules/carts/cart.model.js";
import { CategoryModel } from "../../src/modules/categories/category.model.js";
import { OrderModel } from "../../src/modules/orders/order.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { createUserWithSession } from "../helpers/auth.js";
import { SAMPLE_IMAGE, createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import {
  addToCart,
  authDelete,
  authGet,
  authPatch,
  authPost,
  defaultDeliveryAddress,
} from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";
import { createManagerContext } from "../helpers/manager.js";

const app = createApp();

function productBody(categoryId: string, overrides: Record<string, unknown> = {}) {
  return {
    name: "Organic Spinach",
    category: categoryId,
    description: "Fresh organic spinach leaves harvested every morning.",
    unit: "500 g",
    regularPrice: 8000,
    discountedPrice: 6500,
    stock: 15,
    lowStockThreshold: 5,
    images: [SAMPLE_IMAGE],
    isActive: true,
    ...overrides,
  };
}

describe("manager products", () => {
  beforeAll(async () => {
    await connectTestDatabase("manager_products");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("authorization and ownership", () => {
    it("rejects customers and admins on product routes", async () => {
      for (const role of ["customer", "admin"] as const) {
        const { cookies } = await createUserWithSession(app, {
          email: `${role}-products@example.com`,
          role,
        });
        const list = await authGet(app, cookies, "/api/manager/products").expect(403);
        expect(list.body.error.code).toBe("FORBIDDEN");
        const create = await authPost(app, cookies, "/api/manager/products", {}).expect(403);
        expect(create.body.error.code).toBe("FORBIDDEN");
      }
    });

    it("reports MANAGER_STORE_NOT_FOUND for unassigned managers across product routes", async () => {
      const { cookies } = await createManagerContext(app, {
        email: "unassigned-products@example.com",
        assignStore: false,
      });
      const category = await createCategory({ slug: "vegetables" });
      const productId = new Types.ObjectId().toString();

      const list = await authGet(app, cookies, "/api/manager/products").expect(404);
      expect(list.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");

      const create = await authPost(
        app,
        cookies,
        "/api/manager/products",
        productBody(category._id.toString()),
      ).expect(404);
      expect(create.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");

      const get = await authGet(app, cookies, `/api/manager/products/${productId}`).expect(404);
      expect(get.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");

      const update = await authPatch(app, cookies, `/api/manager/products/${productId}`, {
        name: "Renamed",
      }).expect(404);
      expect(update.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");

      const inventory = await authPatch(
        app,
        cookies,
        `/api/manager/products/${productId}/inventory`,
        { stock: 5 },
      ).expect(404);
      expect(inventory.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");

      const remove = await authDelete(app, cookies, `/api/manager/products/${productId}`).expect(404);
      expect(remove.body.error.code).toBe("MANAGER_STORE_NOT_FOUND");
    });

    it("returns 404 for another store's product on detail, update, inventory and delete", async () => {
      const category = await createCategory({ slug: "vegetables" });
      const own = await createManagerContext(app);
      const otherStore = await createStore({ slug: "other-store" });
      const foreign = await createProduct({
        slug: "foreign-product",
        store: otherStore._id,
        category: category._id,
        name: "Foreign Product",
        stock: 9,
      });

      const detail = await authGet(app, own.cookies, `/api/manager/products/${foreign._id}`).expect(404);
      expect(detail.body.error.code).toBe("PRODUCT_NOT_FOUND");

      const list = await authGet(app, own.cookies, "/api/manager/products").expect(200);
      expect(list.body.data.products).toEqual([]);

      const update = await authPatch(app, own.cookies, `/api/manager/products/${foreign._id}`, {
        name: "Hijacked",
      }).expect(404);
      expect(update.body.error.code).toBe("PRODUCT_NOT_FOUND");

      const inventory = await authPatch(
        app,
        own.cookies,
        `/api/manager/products/${foreign._id}/inventory`,
        { stock: 0 },
      ).expect(404);
      expect(inventory.body.error.code).toBe("PRODUCT_NOT_FOUND");

      const remove = await authDelete(app, own.cookies, `/api/manager/products/${foreign._id}`).expect(404);
      expect(remove.body.error.code).toBe("PRODUCT_NOT_FOUND");

      const persisted = await ProductModel.findById(foreign._id).lean();
      expect(persisted).toMatchObject({ name: "Foreign Product", stock: 9 });
    });

    it("rejects malformed product identifiers with 422", async () => {
      const { cookies } = await createManagerContext(app);

      const get = await authGet(app, cookies, "/api/manager/products/not-an-id").expect(422);
      expect(get.body.error.code).toBe("VALIDATION_ERROR");
      await authPatch(app, cookies, "/api/manager/products/not-an-id", { name: "X" }).expect(422);
      await authDelete(app, cookies, "/api/manager/products/not-an-id").expect(422);
    });
  });

  describe("GET /api/manager/products", () => {
    it("lists only the assigned store's products with filters, sorting and pagination", async () => {
      const { cookies, store } = await createManagerContext(app);
      const otherStore = await createStore({ slug: "other-store" });
      const vegetables = await createCategory({ slug: "vegetables", name: "Vegetables" });
      const fruits = await createCategory({ slug: "fruits", name: "Fruits" });
      const t1 = new Date("2026-03-01T00:00:00.000Z");
      const t2 = new Date("2026-03-02T00:00:00.000Z");
      const t3 = new Date("2026-03-03T00:00:00.000Z");
      const t4 = new Date("2026-03-04T00:00:00.000Z");

      const alpha = await createProduct({
        slug: "alpha-apples",
        name: "Alpha Apples",
        store: store._id,
        category: fruits._id,
        regularPrice: 5000,
        discountedPrice: 4000,
        stock: 8,
        lowStockThreshold: 5,
        createdAt: t1,
      });
      const beta = await createProduct({
        slug: "beta-bananas",
        name: "Beta Bananas",
        store: store._id,
        category: fruits._id,
        regularPrice: 9000,
        discountedPrice: null,
        stock: 2,
        lowStockThreshold: 5,
        createdAt: t2,
      });
      const gamma = await createProduct({
        slug: "gamma-greens",
        name: "Gamma Greens",
        store: store._id,
        category: vegetables._id,
        regularPrice: 3000,
        discountedPrice: 2500,
        stock: 0,
        lowStockThreshold: 5,
        createdAt: t3,
      });
      const delta = await createProduct({
        slug: "delta-dates",
        name: "Delta Dates",
        store: store._id,
        category: fruits._id,
        regularPrice: 12000,
        stock: 4,
        isActive: false,
        createdAt: t4,
      });
      const foreign = await createProduct({
        slug: "foreign-rice",
        name: "Foreign Rice",
        store: otherStore._id,
        category: vegetables._id,
        regularPrice: 1000,
        stock: 50,
      });

      const all = await authGet(app, cookies, "/api/manager/products").expect(200);
      expect(all.body.meta).toEqual({ page: 1, limit: 12, total: 4, totalPages: 1 });
      const ids = (all.body.data.products as Array<{ id: string }>).map((product) => product.id);
      expect(ids).toHaveLength(4);
      expect(ids).not.toContain(foreign._id.toString());
      expect(ids[0]).toBe(delta._id.toString());

      const alphaItem = (all.body.data.products as Array<Record<string, unknown>>).find(
        (product) => product.id === alpha._id.toString(),
      );
      expect(alphaItem).toEqual({
        id: alpha._id.toString(),
        name: "Alpha Apples",
        slug: "alpha-apples",
        description: alpha.description,
        images: [SAMPLE_IMAGE],
        unit: "1 kg",
        regularPrice: 5000,
        discountedPrice: 4000,
        effectivePrice: 4000,
        discountPercent: 20,
        stock: 8,
        lowStockThreshold: 5,
        inStock: true,
        lowStock: false,
        isActive: true,
        category: { id: fruits._id.toString(), name: "Fruits", slug: "fruits" },
        store: { id: store._id.toString(), name: "Assigned Store", slug: "assigned-store" },
        createdAt: t1.toISOString(),
        updatedAt: expect.any(String),
      });

      async function idsForQuery(query: string): Promise<string[]> {
        const response = await authGet(app, cookies, `/api/manager/products${query}`).expect(200);
        return (response.body.data.products as Array<{ id: string }>).map((product) => product.id);
      }

      expect(await idsForQuery("?status=in_stock")).toEqual(
        expect.arrayContaining([alpha._id.toString(), beta._id.toString()]),
      );
      expect((await idsForQuery("?status=in_stock")).length).toBe(2);
      expect(await idsForQuery("?status=low_stock")).toEqual([beta._id.toString()]);
      expect(await idsForQuery("?status=out_of_stock")).toEqual([gamma._id.toString()]);
      expect(await idsForQuery("?status=inactive")).toEqual([delta._id.toString()]);
      expect((await idsForQuery("?status=all")).length).toBe(4);

      expect(await idsForQuery("?category=fruits")).toEqual(
        expect.arrayContaining([alpha._id.toString(), beta._id.toString(), delta._id.toString()]),
      );
      expect((await idsForQuery("?category=fruits")).length).toBe(3);
      expect(await idsForQuery("?category=unknown")).toEqual([]);

      expect(await idsForQuery("?q=gamma")).toEqual([gamma._id.toString()]);
      expect(await idsForQuery("?q=DESCRIPTIVE%20DEMO")).toEqual(
        expect.arrayContaining([
          alpha._id.toString(),
          beta._id.toString(),
          gamma._id.toString(),
          delta._id.toString(),
        ]),
      );

      expect(await idsForQuery("?sort=name_asc")).toEqual([
        alpha._id.toString(),
        beta._id.toString(),
        delta._id.toString(),
        gamma._id.toString(),
      ]);
      expect(await idsForQuery("?sort=price_asc")).toEqual([
        gamma._id.toString(),
        alpha._id.toString(),
        beta._id.toString(),
        delta._id.toString(),
      ]);
      expect(await idsForQuery("?sort=price_desc")).toEqual([
        delta._id.toString(),
        beta._id.toString(),
        alpha._id.toString(),
        gamma._id.toString(),
      ]);
      expect(await idsForQuery("?sort=stock_asc")).toEqual([
        gamma._id.toString(),
        beta._id.toString(),
        delta._id.toString(),
        alpha._id.toString(),
      ]);
      expect(await idsForQuery("?sort=stock_desc")).toEqual([
        alpha._id.toString(),
        delta._id.toString(),
        beta._id.toString(),
        gamma._id.toString(),
      ]);
      expect(await idsForQuery("?sort=newest")).toEqual([
        delta._id.toString(),
        gamma._id.toString(),
        beta._id.toString(),
        alpha._id.toString(),
      ]);

      const pageOne = await authGet(app, cookies, "/api/manager/products?limit=2&page=1").expect(200);
      expect(pageOne.body.meta).toEqual({ page: 1, limit: 2, total: 4, totalPages: 2 });
      expect(pageOne.body.data.products).toHaveLength(2);

      const pageTwo = await authGet(app, cookies, "/api/manager/products?limit=2&page=2").expect(200);
      expect(pageTwo.body.meta).toEqual({ page: 2, limit: 2, total: 4, totalPages: 2 });
      expect(pageTwo.body.data.products).toHaveLength(2);

      const pageThree = await authGet(app, cookies, "/api/manager/products?limit=2&page=3").expect(200);
      expect(pageThree.body.meta).toEqual({ page: 3, limit: 2, total: 4, totalPages: 2 });
      expect(pageThree.body.data.products).toEqual([]);
    });

    it("escapes regular expression characters in search queries", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "pantry" });
      await createProduct({
        slug: "honey",
        name: "100% Organic (Pure) Honey",
        store: store._id,
        category: category._id,
      });
      await createProduct({
        slug: "rice",
        name: "Plain Rice",
        store: store._id,
        category: category._id,
      });

      const literal = await authGet(
        app,
        cookies,
        `/api/manager/products?q=${encodeURIComponent("(pure)")}`,
      ).expect(200);
      expect(literal.body.data.products).toHaveLength(1);
      expect(literal.body.data.products[0].name).toBe("100% Organic (Pure) Honey");

      const wildcard = await authGet(
        app,
        cookies,
        `/api/manager/products?q=${encodeURIComponent(".*")}`,
      ).expect(200);
      expect(wildcard.body.data.products).toEqual([]);
    });

    it("validates list query parameters", async () => {
      const { cookies } = await createManagerContext(app);

      for (const query of [
        "?status=broken",
        "?sort=broken",
        "?page=0",
        "?page=1.5",
        "?limit=0",
        "?limit=49",
        `?q=${"a".repeat(101)}`,
        "?category=Invalid%20Slug",
      ]) {
        const response = await authGet(app, cookies, `/api/manager/products${query}`).expect(422);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
      }
    });
  });

  describe("GET /api/manager/products/:id", () => {
    it("returns a single product for the assigned store", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "vegetables", name: "Vegetables" });
      const product = await createProduct({
        slug: "detail-product",
        name: "Detail Product",
        store: store._id,
        category: category._id,
        regularPrice: 10000,
        discountedPrice: 7500,
        stock: 3,
        lowStockThreshold: 5,
      });

      const response = await authGet(app, cookies, `/api/manager/products/${product._id}`).expect(200);
      expect(response.body.data.product).toMatchObject({
        id: product._id.toString(),
        name: "Detail Product",
        slug: "detail-product",
        regularPrice: 10000,
        discountedPrice: 7500,
        effectivePrice: 7500,
        discountPercent: 25,
        stock: 3,
        lowStockThreshold: 5,
        inStock: true,
        lowStock: true,
        isActive: true,
        category: { id: category._id.toString(), name: "Vegetables", slug: "vegetables" },
        store: { id: store._id.toString(), name: "Assigned Store", slug: "assigned-store" },
      });

      const missing = await authGet(
        app,
        cookies,
        `/api/manager/products/${new Types.ObjectId()}`,
      ).expect(404);
      expect(missing.body.error.code).toBe("PRODUCT_NOT_FOUND");
    });
  });

  describe("POST /api/manager/products", () => {
    it("creates a product for the manager's own store with generated slug and defaults", async () => {
      const { cookies, store, manager } = await createManagerContext(app);
      const otherStore = await createStore({ slug: "other-store" });
      const category = await createCategory({ slug: "vegetables", name: "Vegetables" });

      const response = await authPost(
        app,
        cookies,
        "/api/manager/products",
        productBody(category._id.toString(), {
          name: "Fresh Organic Spinach!",
          store: otherStore._id.toString(),
          slug: "client-supplied-slug",
          createdBy: new Types.ObjectId().toString(),
        }),
      ).expect(201);

      expect(response.body.data.product).toMatchObject({
        name: "Fresh Organic Spinach!",
        slug: "fresh-organic-spinach",
        description: "Fresh organic spinach leaves harvested every morning.",
        images: [SAMPLE_IMAGE],
        unit: "500 g",
        regularPrice: 8000,
        discountedPrice: 6500,
        effectivePrice: 6500,
        discountPercent: 19,
        stock: 15,
        lowStockThreshold: 5,
        inStock: true,
        lowStock: false,
        isActive: true,
        category: { id: category._id.toString(), name: "Vegetables", slug: "vegetables" },
        store: { id: store._id.toString(), name: "Assigned Store", slug: "assigned-store" },
      });

      const persisted = await ProductModel.findById(response.body.data.product.id).lean();
      expect(persisted?.store.toString()).toBe(store._id.toString());
      expect(persisted?.createdBy?.toString()).toBe(manager._id.toString());
      expect(persisted?.slug).toBe("fresh-organic-spinach");

      const minimal = await authPost(app, cookies, "/api/manager/products", {
        name: "Minimal Mustard Oil",
        category: category._id.toString(),
        description: "Cold pressed mustard oil in a reusable bottle.",
        unit: "1 L",
        regularPrice: 32000,
      }).expect(201);

      expect(minimal.body.data.product).toMatchObject({
        slug: "minimal-mustard-oil",
        discountedPrice: null,
        effectivePrice: 32000,
        discountPercent: 0,
        stock: 0,
        lowStockThreshold: 10,
        images: [],
        isActive: true,
        inStock: false,
        lowStock: false,
      });
    });

    it("generates unique slugs with numeric suffixes and handles non-Latin names", async () => {
      const { cookies, store } = await createManagerContext(app);
      const otherStore = await createStore({ slug: "other-store" });
      const category = await createCategory({ slug: "fruits" });

      await createProduct({
        slug: "fresh-apples",
        name: "Existing Apples",
        store: otherStore._id,
        category: category._id,
      });

      const body = productBody(category._id.toString(), { name: "Fresh Apples" });
      const first = await authPost(app, cookies, "/api/manager/products", body).expect(201);
      expect(first.body.data.product.slug).toBe("fresh-apples-2");

      const second = await authPost(app, cookies, "/api/manager/products", body).expect(201);
      expect(second.body.data.product.slug).toBe("fresh-apples-3");

      const bangla = await authPost(
        app,
        cookies,
        "/api/manager/products",
        productBody(category._id.toString(), { name: "আমের আচার" }),
      ).expect(201);
      expect(bangla.body.data.product.slug).toBe("product");

      const banglaSecond = await authPost(
        app,
        cookies,
        "/api/manager/products",
        productBody(category._id.toString(), { name: "লিচুর আচার" }),
      ).expect(201);
      expect(banglaSecond.body.data.product.slug).toBe("product-2");

      expect(await ProductModel.countDocuments({ store: store._id })).toBe(4);
    });

    it("validates product fields on the server", async () => {
      const { cookies } = await createManagerContext(app);
      const category = await createCategory({ slug: "vegetables" });

      const cases: Array<{ label: string; overrides: Record<string, unknown>; path: string }> = [
        { label: "short name", overrides: { name: "A" }, path: "name" },
        { label: "short description", overrides: { description: "short" }, path: "description" },
        { label: "blank unit", overrides: { unit: "  " }, path: "unit" },
        { label: "negative price", overrides: { regularPrice: -1 }, path: "regularPrice" },
        { label: "fractional price", overrides: { regularPrice: 100.5 }, path: "regularPrice" },
        {
          label: "huge price",
          overrides: { regularPrice: 100_000_001 },
          path: "regularPrice",
        },
        {
          label: "discount above regular",
          overrides: { regularPrice: 5000, discountedPrice: 6000 },
          path: "discountedPrice",
        },
        { label: "negative stock", overrides: { stock: -1 }, path: "stock" },
        { label: "fractional stock", overrides: { stock: 2.5 }, path: "stock" },
        {
          label: "negative threshold",
          overrides: { lowStockThreshold: -1 },
          path: "lowStockThreshold",
        },
        {
          label: "unsafe image URL",
          overrides: { images: ["javascript:alert(1)"] },
          path: "images",
        },
        {
          label: "too many images",
          overrides: {
            images: Array.from({ length: 7 }, (_, index) => `https://example.com/i-${index}.jpg`),
          },
          path: "images",
        },
        { label: "non-boolean active", overrides: { isActive: "yes" }, path: "isActive" },
        { label: "malformed category", overrides: { category: "not-an-id" }, path: "category" },
      ];

      for (const testCase of cases) {
        const response = await authPost(
          app,
          cookies,
          "/api/manager/products",
          productBody(category._id.toString(), testCase.overrides),
        ).expect(422);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
        const paths = (response.body.error.details.issues as Array<{ path: string }>).map(
          (issue) => issue.path,
        );
        expect(
          paths.some((issuePath) => issuePath.startsWith(testCase.path)),
          `${testCase.label} should report ${testCase.path}, got ${paths.join(", ")}`,
        ).toBe(true);
      }

      const missingRequired = await authPost(app, cookies, "/api/manager/products", {
        name: "Missing Fields",
      }).expect(422);
      const missingPaths = (
        missingRequired.body.error.details.issues as Array<{ path: string }>
      ).map((issue) => issue.path);
      expect(missingPaths).toEqual(
        expect.arrayContaining(["category", "description", "unit", "regularPrice"]),
      );
    });

    it("requires an existing active category", async () => {
      const { cookies } = await createManagerContext(app);
      const inactive = await createCategory({ slug: "archived", isActive: false });

      const unknown = await authPost(
        app,
        cookies,
        "/api/manager/products",
        productBody(new Types.ObjectId().toString()),
      ).expect(404);
      expect(unknown.body.error.code).toBe("CATEGORY_NOT_FOUND");

      const unavailable = await authPost(
        app,
        cookies,
        "/api/manager/products",
        productBody(inactive._id.toString()),
      ).expect(422);
      expect(unavailable.body.error.code).toBe("CATEGORY_INACTIVE");

      expect(await ProductModel.countDocuments({})).toBe(0);
    });
  });

  describe("PATCH /api/manager/products/:id", () => {
    it("updates editable fields while keeping the slug stable and excluding stock", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "vegetables" });
      const fruits = await createCategory({ slug: "fruits" });
      const product = await createProduct({
        slug: "stable-slug",
        name: "Old Name",
        store: store._id,
        category: category._id,
        regularPrice: 8000,
        discountedPrice: 6500,
        stock: 12,
        lowStockThreshold: 5,
      });

      const response = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        name: "New Name",
        description: "An updated description for the product.",
        unit: "1 kg",
        regularPrice: 9000,
        discountedPrice: 7000,
        lowStockThreshold: 4,
        images: ["https://example.com/new-1.jpg", "https://example.com/new-2.jpg"],
        isActive: false,
        category: fruits._id.toString(),
      }).expect(200);

      expect(response.body.data.product).toMatchObject({
        id: product._id.toString(),
        name: "New Name",
        slug: "stable-slug",
        description: "An updated description for the product.",
        unit: "1 kg",
        regularPrice: 9000,
        discountedPrice: 7000,
        effectivePrice: 7000,
        discountPercent: 22,
        stock: 12,
        lowStockThreshold: 4,
        images: ["https://example.com/new-1.jpg", "https://example.com/new-2.jpg"],
        isActive: false,
        category: { id: fruits._id.toString(), slug: "fruits" },
      });

      const stockAttempt = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        name: "Stock Safe",
        stock: 999,
      }).expect(200);
      expect(stockAttempt.body.data.product).toMatchObject({ name: "Stock Safe", stock: 12 });

      const persisted = await ProductModel.findById(product._id).lean();
      expect(persisted?.stock).toBe(12);
      expect(persisted?.slug).toBe("stable-slug");
    });

    it("clears the discount and enforces discount rules against the effective regular price", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "vegetables" });
      const product = await createProduct({
        slug: "discount-product",
        store: store._id,
        category: category._id,
        regularPrice: 8000,
        discountedPrice: 6500,
      });

      const tooLowRegular = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        regularPrice: 6000,
      }).expect(422);
      expect(tooLowRegular.body.error.code).toBe("VALIDATION_ERROR");
      expect(tooLowRegular.body.error.details.issues[0].path).toBe("discountedPrice");

      const tooHighDiscount = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        discountedPrice: 9000,
      }).expect(422);
      expect(tooHighDiscount.body.error.details.issues[0].path).toBe("discountedPrice");

      const stillOriginal = await ProductModel.findById(product._id).lean();
      expect(stillOriginal).toMatchObject({ regularPrice: 8000, discountedPrice: 6500 });

      const cleared = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        discountedPrice: null,
      }).expect(200);
      expect(cleared.body.data.product).toMatchObject({
        regularPrice: 8000,
        discountedPrice: null,
        effectivePrice: 8000,
        discountPercent: 0,
      });

      const blankClears = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        discountedPrice: 5000,
      }).expect(200);
      expect(blankClears.body.data.product).toMatchObject({
        discountedPrice: 5000,
        effectivePrice: 5000,
        discountPercent: 38,
      });

      const blank = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        discountedPrice: "",
      }).expect(200);
      expect(blank.body.data.product).toMatchObject({
        discountedPrice: null,
        effectivePrice: 8000,
        discountPercent: 0,
      });

      const equalPrice = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        discountedPrice: 8000,
      }).expect(200);
      expect(equalPrice.body.data.product).toMatchObject({
        discountedPrice: 8000,
        effectivePrice: 8000,
        discountPercent: 0,
      });
    });

    it("validates category changes and rejects empty or malformed updates", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "vegetables" });
      const inactive = await createCategory({ slug: "archived", isActive: false });
      const product = await createProduct({
        slug: "update-validation",
        store: store._id,
        category: category._id,
      });

      const unknownCategory = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        category: new Types.ObjectId().toString(),
      }).expect(404);
      expect(unknownCategory.body.error.code).toBe("CATEGORY_NOT_FOUND");

      const inactiveCategory = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        category: inactive._id.toString(),
      }).expect(422);
      expect(inactiveCategory.body.error.code).toBe("CATEGORY_INACTIVE");

      const empty = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {}).expect(422);
      expect(empty.body.error.details.issues[0].message).toContain("at least one");

      const unknownOnly = await authPatch(app, cookies, `/api/manager/products/${product._id}`, {
        randomField: "ignored",
      }).expect(422);
      expect(unknownOnly.body.error.code).toBe("VALIDATION_ERROR");

      const persisted = await ProductModel.findById(product._id).lean();
      expect(persisted?.category.toString()).toBe(category._id.toString());
    });
  });

  describe("PATCH /api/manager/products/:id/inventory", () => {
    it("sets absolute stock and threshold values and recomputes stock flags", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "vegetables" });
      const product = await createProduct({
        slug: "inventory-product",
        store: store._id,
        category: category._id,
        stock: 10,
        lowStockThreshold: 5,
      });

      const normal = await authPatch(
        app,
        cookies,
        `/api/manager/products/${product._id}/inventory`,
        { stock: 7 },
      ).expect(200);
      expect(normal.body.data.product).toMatchObject({
        stock: 7,
        lowStockThreshold: 5,
        inStock: true,
        lowStock: false,
      });

      const low = await authPatch(
        app,
        cookies,
        `/api/manager/products/${product._id}/inventory`,
        { stock: 5, lowStockThreshold: 5 },
      ).expect(200);
      expect(low.body.data.product).toMatchObject({
        stock: 5,
        lowStockThreshold: 5,
        inStock: true,
        lowStock: true,
      });

      const out = await authPatch(
        app,
        cookies,
        `/api/manager/products/${product._id}/inventory`,
        { stock: 0 },
      ).expect(200);
      expect(out.body.data.product).toMatchObject({
        stock: 0,
        lowStockThreshold: 5,
        inStock: false,
        lowStock: false,
      });

      const persisted = await ProductModel.findById(product._id).lean();
      expect(persisted).toMatchObject({ stock: 0, lowStockThreshold: 5 });
    });

    it("rejects invalid inventory values", async () => {
      const { cookies, store } = await createManagerContext(app);
      const category = await createCategory({ slug: "vegetables" });
      const product = await createProduct({
        slug: "inventory-invalid",
        store: store._id,
        category: category._id,
        stock: 10,
      });

      for (const body of [
        {},
        { stock: -1 },
        { stock: 1.5 },
        { stock: "abc" },
        { stock: 1_000_001 },
        { stock: 5, lowStockThreshold: -1 },
        { stock: 5, lowStockThreshold: 1.5 },
      ]) {
        const response = await authPatch(
          app,
          cookies,
          `/api/manager/products/${product._id}/inventory`,
          body,
        ).expect(422);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
      }

      const persisted = await ProductModel.findById(product._id).lean();
      expect(persisted?.stock).toBe(10);
    });
  });

  describe("DELETE /api/manager/products/:id", () => {
    it("deletes an owned product, clears it from carts and preserves order snapshots", async () => {
      const { cookies, store } = await createManagerContext(app);
      const otherStore = await createStore({ slug: "other-store" });
      const category = await createCategory({ slug: "vegetables" });
      const product = await createProduct({
        slug: "delete-me",
        name: "Delete Me",
        store: store._id,
        category: category._id,
        stock: 10,
      });
      const otherOwn = await createProduct({
        slug: "keep-me",
        name: "Keep Me",
        store: store._id,
        category: category._id,
      });
      const foreign = await createProduct({
        slug: "foreign-keep",
        name: "Foreign Keep",
        store: otherStore._id,
        category: category._id,
      });
      const { user: customer, cookies: customerCookies } = await createUserWithSession(app, {
        email: "cart-owner@example.com",
      });

      await addToCart(app, customerCookies, product._id, 2);
      await addToCart(app, customerCookies, otherOwn._id, 1);
      await addToCart(app, customerCookies, foreign._id, 1);

      const order = await OrderModel.create({
        orderNumber: `ORD-DEL-${randomBytes(4).toString("hex").toUpperCase()}`,
        checkoutGroup: randomUUID(),
        customer: customer._id,
        store: store._id,
        items: [
          {
            product: product._id,
            name: "Delete Me",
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
        total: 16000,
        deliveryAddress: defaultDeliveryAddress(),
        paymentMethod: "cod",
        paymentStatus: "unpaid",
        status: "pending",
        statusHistory: [{ status: "pending", at: new Date(), by: customer._id, note: null }],
      });

      const response = await authDelete(app, cookies, `/api/manager/products/${product._id}`).expect(200);
      expect(response.body).toEqual({
        success: true,
        data: { deleted: true, productId: product._id.toString() },
      });

      expect(await ProductModel.findById(product._id)).toBeNull();
      expect(await ProductModel.findById(otherOwn._id)).not.toBeNull();
      expect(await ProductModel.findById(foreign._id)).not.toBeNull();

      const cart = await CartModel.findOne({ user: customer._id }).lean();
      const cartProductIds = (cart?.items ?? []).map((item) => item.product.toString());
      expect(cartProductIds).not.toContain(product._id.toString());
      expect(cartProductIds).toEqual(
        expect.arrayContaining([otherOwn._id.toString(), foreign._id.toString()]),
      );
      expect(cartProductIds).toHaveLength(2);

      const preservedOrder = await OrderModel.findById(order._id).lean();
      expect(preservedOrder?.items[0]).toMatchObject({
        product: product._id,
        name: "Delete Me",
        quantity: 1,
      });

      const list = await authGet(app, cookies, "/api/manager/products").expect(200);
      const listedIds = (list.body.data.products as Array<{ id: string }>).map((item) => item.id);
      expect(listedIds).not.toContain(product._id.toString());

      const secondDelete = await authDelete(app, cookies, `/api/manager/products/${product._id}`).expect(404);
      expect(secondDelete.body.error.code).toBe("PRODUCT_NOT_FOUND");

      const foreignDelete = await authDelete(app, cookies, `/api/manager/products/${foreign._id}`).expect(404);
      expect(foreignDelete.body.error.code).toBe("PRODUCT_NOT_FOUND");

      const categoryStillExists = await CategoryModel.findById(category._id).lean();
      expect(categoryStillExists).not.toBeNull();
    });
  });
});
