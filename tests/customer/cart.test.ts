import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { CategoryModel } from "../../src/modules/categories/category.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { StoreModel } from "../../src/modules/stores/store.model.js";
import { createUserWithSession, type CookieJar } from "../helpers/auth.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";
import { authDelete, authGet, authPatch, authPost } from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const app = createApp();

interface CartFixtures {
  category: Awaited<ReturnType<typeof createCategory>>;
  store1: Awaited<ReturnType<typeof createStore>>;
  store2: Awaited<ReturnType<typeof createStore>>;
  productA: Awaited<ReturnType<typeof createProduct>>;
  productB: Awaited<ReturnType<typeof createProduct>>;
  productC: Awaited<ReturnType<typeof createProduct>>;
  jar: CookieJar;
}

async function seedCart(): Promise<CartFixtures> {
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

  const { cookies: jar } = await createUserWithSession(app, { email: "cart@example.com" });
  return { category, store1, store2, productA, productB, productC, jar };
}

function expectEmptyCart(body: unknown): void {
  expect(body).toEqual({
    success: true,
    data: {
      cart: {
        items: [],
        groups: [],
        summary: {
          itemCount: 0,
          subtotal: 0,
          discountTotal: 0,
          deliveryCharge: 0,
          total: 0,
          unavailableCount: 0,
          deliveryFee: 6000,
          freeDeliveryThreshold: 150000,
        },
      },
    },
  });
}

describe("cart", () => {
  beforeAll(async () => {
    await connectTestDatabase("cart");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("requires an authenticated customer", async () => {
    await request(app).get("/api/cart").expect(401);
    await request(app).post("/api/cart/items").send({}).expect(401);

    const { cookies: managerJar } = await createUserWithSession(app, {
      email: "manager@example.com",
      role: "manager",
    });
    const forbidden = await authGet(app, managerJar, "/api/cart").expect(403);
    expect(forbidden.body.error.code).toBe("FORBIDDEN");
    const forbiddenPost = await authPost(app, managerJar, "/api/cart/items", {
      productId: "a".repeat(24),
    }).expect(403);
    expect(forbiddenPost.body.error.code).toBe("FORBIDDEN");
  });

  it("returns an empty cart with documented summary defaults", async () => {
    const { jar } = await seedCart();
    const response = await authGet(app, jar, "/api/cart").expect(200);
    expectEmptyCart(response.body);
  });

  it("adds items, merges duplicates and groups live pricing by store", async () => {
    const { jar, store1, productA, productB, productC } = await seedCart();

    await authPost(app, jar, "/api/cart/items", { productId: productA._id.toString() }).expect(200);
    await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 1,
    }).expect(200);
    await authPost(app, jar, "/api/cart/items", {
      productId: productB._id.toString(),
      quantity: 1,
    }).expect(200);
    const response = await authPost(app, jar, "/api/cart/items", {
      productId: productC._id.toString(),
      quantity: 2,
    }).expect(200);

    expect(response.body.data.cart.summary).toEqual({
      itemCount: 5,
      subtotal: 65000,
      discountTotal: 14000,
      deliveryCharge: 12000,
      total: 63000,
      unavailableCount: 0,
      deliveryFee: 6000,
      freeDeliveryThreshold: 150000,
    });

    const groups = response.body.data.cart.groups as Array<Record<string, unknown>>;
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      store: {
        id: store1._id.toString(),
        name: "Alpha Store",
        slug: "alpha-store",
        isActive: true,
      },
      summary: {
        itemCount: 3,
        subtotal: 25000,
        discountTotal: 4000,
        deliveryCharge: 6000,
        total: 27000,
        freeDeliveryApplied: false,
      },
    });
    const alphaItems = groups[0]?.items as Array<Record<string, unknown>>;
    expect(alphaItems).toHaveLength(2);
    expect(alphaItems[0]).toMatchObject({
      productId: productA._id.toString(),
      quantity: 2,
      available: true,
      reason: null,
      lineSubtotal: 20000,
      lineDiscount: 4000,
      lineTotal: 16000,
      product: {
        id: productA._id.toString(),
        name: "Fresh Tomatoes",
        slug: "tomatoes",
        unit: "1 kg",
        regularPrice: 10000,
        discountedPrice: 8000,
        effectivePrice: 8000,
        discountPercent: 20,
        stock: 5,
        inStock: true,
        isActive: true,
      },
    });
    expect(groups[1]).toMatchObject({
      summary: {
        itemCount: 2,
        subtotal: 40000,
        discountTotal: 10000,
        deliveryCharge: 6000,
        total: 36000,
      },
    });

    // Cart is persisted: a fresh GET returns the same resolved cart.
    const persisted = await authGet(app, jar, "/api/cart").expect(200);
    expect(persisted.body.data.cart.summary).toEqual(response.body.data.cart.summary);
  });

  it("recomputes live prices and flags stale or unavailable items", async () => {
    const { jar, category, productA, productB } = await seedCart();
    await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 2,
    }).expect(200);
    await authPost(app, jar, "/api/cart/items", {
      productId: productB._id.toString(),
      quantity: 1,
    }).expect(200);

    // Price change in the database is reflected immediately (never cached in cart).
    await ProductModel.updateOne(
      { _id: productA._id },
      { $set: { discountedPrice: 5000 } },
    );
    const repriced = await authGet(app, jar, "/api/cart").expect(200);
    expect(repriced.body.data.cart.items[0].lineTotal).toBe(10000);
    expect(repriced.body.data.cart.summary.total).toBe(10000 + 5000 + 6000);

    // Stock drop below the requested quantity makes the line unavailable and excludes it.
    await ProductModel.updateOne({ _id: productA._id }, { $set: { stock: 1 } });
    const lowStock = await authGet(app, jar, "/api/cart").expect(200);
    expect(lowStock.body.data.cart.items[0]).toMatchObject({
      available: false,
      reason: "Only 1 left in stock.",
    });
    expect(lowStock.body.data.cart.summary).toMatchObject({
      itemCount: 3,
      unavailableCount: 1,
      subtotal: 5000,
      discountTotal: 0,
      deliveryCharge: 6000,
      total: 11000,
    });

    // Inactive product / store / category and missing product all explain unavailability.
    await ProductModel.updateOne({ _id: productA._id }, { $set: { isActive: false, stock: 9 } });
    const inactive = await authGet(app, jar, "/api/cart").expect(200);
    expect(inactive.body.data.cart.items[0]).toMatchObject({
      available: false,
      reason: "This product is no longer available.",
    });

    await ProductModel.updateOne({ _id: productA._id }, { $set: { isActive: true } });
    await StoreModel.updateOne({ _id: productA.store }, { $set: { isActive: false } });
    const storeInactive = await authGet(app, jar, "/api/cart").expect(200);
    expect(storeInactive.body.data.cart.items[0]).toMatchObject({
      available: false,
      reason: "This store is not currently accepting orders.",
    });

    await StoreModel.updateOne({ _id: productA.store }, { $set: { isActive: true } });
    await CategoryModel.updateOne({ _id: category._id }, { $set: { isActive: false } });
    const categoryInactive = await authGet(app, jar, "/api/cart").expect(200);
    expect(categoryInactive.body.data.cart.items[0]).toMatchObject({
      available: false,
      reason: "This product is no longer available.",
    });

    await CategoryModel.updateOne({ _id: category._id }, { $set: { isActive: true } });
    await ProductModel.deleteOne({ _id: productA._id });
    const missing = await authGet(app, jar, "/api/cart").expect(200);
    expect(missing.body.data.cart.items[0]).toMatchObject({
      productId: productA._id.toString(),
      product: null,
      available: false,
      reason: "This product is no longer available.",
      lineSubtotal: 0,
      lineDiscount: 0,
      lineTotal: 0,
    });
    expect(missing.body.data.cart.groups).toHaveLength(2);
    expect(missing.body.data.cart.groups[1].store).toBeNull();
  });

  it("applies free delivery per store at the regular-price threshold", async () => {
    const { jar, category, store1 } = await seedCart();
    const expensive = await createProduct({
      slug: "premium-basket",
      name: "Premium Basket",
      store: store1._id,
      category: category._id,
      regularPrice: 150000,
      discountedPrice: null,
      stock: 3,
    });

    await authPost(app, jar, "/api/cart/items", {
      productId: expensive._id.toString(),
      quantity: 1,
    }).expect(200);
    const reached = await authGet(app, jar, "/api/cart").expect(200);
    expect(reached.body.data.cart.groups[0].summary).toMatchObject({
      subtotal: 150000,
      deliveryCharge: 0,
      freeDeliveryApplied: true,
      total: 150000,
    });
    expect(reached.body.data.cart.summary).toMatchObject({
      deliveryCharge: 0,
      total: 150000,
    });

    // Discounts do not reduce the threshold check: subtotal is computed from regular prices.
    await ProductModel.updateOne(
      { _id: expensive._id },
      { $set: { discountedPrice: 100000 } },
    );
    const discounted = await authGet(app, jar, "/api/cart").expect(200);
    expect(discounted.body.data.cart.groups[0].summary).toMatchObject({
      subtotal: 150000,
      discountTotal: 50000,
      deliveryCharge: 0,
      total: 100000,
      freeDeliveryApplied: true,
    });
  });

  it("validates add-to-cart input and rejects unavailable products or quantities", async () => {
    const { jar, productA } = await seedCart();

    const invalidId = await authPost(app, jar, "/api/cart/items", {
      productId: "not-an-id",
    }).expect(422);
    expect(invalidId.body.error.code).toBe("VALIDATION_ERROR");

    const notFound = await authPost(app, jar, "/api/cart/items", {
      productId: "a".repeat(24),
    }).expect(404);
    expect(notFound.body.error.code).toBe("PRODUCT_NOT_FOUND");

    const badQuantity = await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 0,
    }).expect(422);
    expect(badQuantity.body.error.code).toBe("VALIDATION_ERROR");

    const overLimit = await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 100,
    }).expect(409);
    expect(overLimit.body.error.code).toBe("CART_QUANTITY_LIMIT");

    const overStock = await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 6,
    }).expect(409);
    expect(overStock.body).toEqual({
      success: false,
      error: {
        code: "INSUFFICIENT_STOCK",
        message: "Only 5 of Fresh Tomatoes available.",
        details: { productId: productA._id.toString(), availableQuantity: 5 },
      },
    });

    await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 4,
    }).expect(200);
    const exceedsStockOnMerge = await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 2,
    }).expect(409);
    expect(exceedsStockOnMerge.body.error.code).toBe("INSUFFICIENT_STOCK");

    await ProductModel.updateOne({ _id: productA._id }, { $set: { stock: 0 } });
    const outOfStock = await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
    }).expect(409);
    expect(outOfStock.body).toEqual({
      success: false,
      error: {
        code: "INSUFFICIENT_STOCK",
        message: "Fresh Tomatoes is out of stock.",
        details: { productId: productA._id.toString(), availableQuantity: 0 },
      },
    });
  });

  it("updates, removes and clears cart items", async () => {
    const { jar, productA, productB } = await seedCart();
    await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 1,
    }).expect(200);
    await authPost(app, jar, "/api/cart/items", {
      productId: productB._id.toString(),
      quantity: 2,
    }).expect(200);

    const updated = await authPatch(
      app,
      jar,
      `/api/cart/items/${productA._id.toString()}`,
      { quantity: 3 },
    ).expect(200);
    expect(updated.body.data.cart.summary.itemCount).toBe(5);

    const overLimit = await authPatch(
      app,
      jar,
      `/api/cart/items/${productA._id.toString()}`,
      { quantity: 100 },
    ).expect(409);
    expect(overLimit.body.error.code).toBe("CART_QUANTITY_LIMIT");

    const overStock = await authPatch(
      app,
      jar,
      `/api/cart/items/${productA._id.toString()}`,
      { quantity: 6 },
    ).expect(409);
    expect(overStock.body.error.code).toBe("INSUFFICIENT_STOCK");

    const missingItem = await authPatch(
      app,
      jar,
      `/api/cart/items/${"b".repeat(24)}`,
      { quantity: 1 },
    ).expect(404);
    expect(missingItem.body.error.code).toBe("CART_ITEM_NOT_FOUND");

    const removed = await authDelete(
      app,
      jar,
      `/api/cart/items/${productA._id.toString()}`,
    ).expect(200);
    expect(removed.body.data.cart.items).toHaveLength(1);
    expect(removed.body.data.cart.summary.itemCount).toBe(2);

    const removedAgain = await authDelete(
      app,
      jar,
      `/api/cart/items/${productA._id.toString()}`,
    ).expect(200);
    expect(removedAgain.body.data.cart.summary.itemCount).toBe(2);

    const cleared = await authDelete(app, jar, "/api/cart").expect(200);
    expectEmptyCart(cleared.body);
  });

  it("isolates carts between customers", async () => {
    const { jar, productA } = await seedCart();
    const { cookies: otherJar } = await createUserWithSession(app, {
      email: "other-cart@example.com",
    });

    await authPost(app, jar, "/api/cart/items", {
      productId: productA._id.toString(),
      quantity: 1,
    }).expect(200);

    const otherCart = await authGet(app, otherJar, "/api/cart").expect(200);
    expectEmptyCart(otherCart.body);
    expect(await ProductModel.findById(productA._id).then((doc) => doc?.stock)).toBe(5);
  });
});
