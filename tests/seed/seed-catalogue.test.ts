import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { CategoryModel } from "../../src/modules/categories/category.model.js";
import { ProductModel } from "../../src/modules/products/product.model.js";
import { StoreModel } from "../../src/modules/stores/store.model.js";
import {
  SEED_CATEGORIES,
  SEED_PRODUCTS,
  SEED_STORES,
} from "../../src/seed/catalogue-data.js";
import {
  CATALOGUE_EPOCH_MS,
  PRODUCT_SPACING_MS,
  seedCatalogue,
} from "../../src/seed/seed-catalogue.service.js";
import { injectMongoUri } from "../helpers/context.js";
import {
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from "../helpers/database.js";
import { createCategory, createProduct, createStore } from "../helpers/catalogue.js";

const app = createApp();

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const OUT_OF_STOCK_SLUGS = [
  "green-capsicum",
  "kashmiri-apples",
  "deshi-eggs",
  "tilapia-fish",
] as const;

function effectivePrice(product: (typeof SEED_PRODUCTS)[number]): number {
  return product.discountedPrice !== null && product.discountedPrice < product.regularPrice
    ? product.discountedPrice
    : product.regularPrice;
}

describe("demo catalogue seed data", () => {
  it("contains 8 categories, 5 stores and 40 products with unique valid slugs", () => {
    expect(SEED_CATEGORIES).toHaveLength(8);
    expect(SEED_STORES).toHaveLength(5);
    expect(SEED_PRODUCTS).toHaveLength(40);

    const categorySlugs = SEED_CATEGORIES.map((category) => category.slug);
    const storeSlugs = SEED_STORES.map((store) => store.slug);
    const productSlugs = SEED_PRODUCTS.map((product) => product.slug);

    expect(new Set(categorySlugs).size).toBe(categorySlugs.length);
    expect(new Set(storeSlugs).size).toBe(storeSlugs.length);
    expect(new Set(productSlugs).size).toBe(productSlugs.length);

    for (const slug of [...categorySlugs, ...storeSlugs, ...productSlugs]) {
      expect(slug).toMatch(SLUG_PATTERN);
    }

    // Categories are sorted 1..8 for merchandising.
    expect(SEED_CATEGORIES.map((category) => category.sortOrder)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    const storeNames = SEED_STORES.map((store) => store.name);
    expect(new Set(storeNames).size).toBe(storeNames.length);
    const phones = SEED_STORES.map((store) => store.phone);
    expect(new Set(phones).size).toBe(phones.length);
    for (const phone of phones) {
      expect(phone).toMatch(/^\+880 1711-0001\d{2}$/);
    }
  });

  it("gives every category exactly 5 products and references only seeded stores and categories", () => {
    const categorySlugs = new Set(SEED_CATEGORIES.map((category) => category.slug));
    const storeSlugs = new Set(SEED_STORES.map((store) => store.slug));

    for (const category of SEED_CATEGORIES) {
      const products = SEED_PRODUCTS.filter((product) => product.category === category.slug);
      expect(products).toHaveLength(5);
    }

    for (const product of SEED_PRODUCTS) {
      expect(categorySlugs.has(product.category)).toBe(true);
      expect(storeSlugs.has(product.store)).toBe(true);
      expect(product.name.trim().length).toBeGreaterThanOrEqual(2);
      expect(product.name.length).toBeLessThanOrEqual(140);
      expect(product.description.length).toBeGreaterThanOrEqual(10);
      expect(product.description.length).toBeLessThanOrEqual(3000);
      expect(product.unit.length).toBeGreaterThan(0);
    }
  });

  it("keeps product pricing, stock and image data within model rules", () => {
    for (const product of SEED_PRODUCTS) {
      expect(Number.isInteger(product.regularPrice)).toBe(true);
      expect(product.regularPrice).toBeGreaterThan(0);
      expect(Number.isInteger(product.stock)).toBe(true);
      expect(product.stock).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(product.lowStockThreshold)).toBe(true);

      if (product.discountedPrice !== null) {
        expect(Number.isInteger(product.discountedPrice)).toBe(true);
        expect(product.discountedPrice).toBeGreaterThanOrEqual(0);
        expect(product.discountedPrice).toBeLessThan(product.regularPrice);
      }

      expect(product.images.length).toBeGreaterThanOrEqual(1);
      expect(product.images.length).toBeLessThanOrEqual(6);
      for (const image of product.images) {
        expect(image).toMatch(/^https:\/\/images\.unsplash\.com\/photo-[a-z0-9-]+\?/);
      }
    }

    for (const category of SEED_CATEGORIES) {
      expect(category.imageUrl).toMatch(/^https:\/\/images\.unsplash\.com\//);
      expect(category.icon).toMatch(/^[a-z-]+$/);
    }
    for (const store of SEED_STORES) {
      expect(store.coverUrl).toMatch(/^https:\/\/images\.unsplash\.com\//);
    }
  });

  it("has 24 discounted products, 36 in stock and exactly 4 clearly listed out-of-stock products", () => {
    const discounted = SEED_PRODUCTS.filter((product) => product.discountedPrice !== null);
    expect(discounted).toHaveLength(24);

    const outOfStock = SEED_PRODUCTS.filter((product) => product.stock === 0).map(
      (product) => product.slug,
    );
    expect(outOfStock.sort()).toEqual([...OUT_OF_STOCK_SLUGS].sort());

    const inStock = SEED_PRODUCTS.filter((product) => product.stock > 0);
    expect(inStock).toHaveLength(36);
  });

  it("uses fictional Bangladeshi store details in Dhaka", () => {
    for (const store of SEED_STORES) {
      expect(store.address).toContain("Dhaka");
      expect(store.description.length).toBeGreaterThan(20);
      expect(store.openingHours.length).toBeGreaterThan(5);
      expect(store.logoUrl).toBeNull();
    }
  });
});

describe("seedCatalogue() service", () => {
  beforeAll(async () => {
    await connectTestDatabase("seed_catalogue");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("creates every seed document on the first run with deterministic product timestamps", async () => {
    const now = new Date("2026-05-01T10:00:00.000Z");
    const result = await seedCatalogue(now);

    expect(result).toEqual({
      categories: { created: 8, updated: 0, unchanged: 0, total: 8 },
      stores: { created: 5, updated: 0, unchanged: 0, total: 5 },
      products: { created: 40, updated: 0, unchanged: 0, total: 40 },
    });

    expect(await CategoryModel.countDocuments()).toBe(8);
    expect(await StoreModel.countDocuments()).toBe(5);
    expect(await ProductModel.countDocuments()).toBe(40);

    // Categories: active, trimmed, in seed order.
    const categories = await CategoryModel.find().sort({ sortOrder: 1 }).lean();
    expect(categories.map((category) => category.slug)).toEqual(
      SEED_CATEGORIES.map((category) => category.slug),
    );
    for (const category of categories) {
      expect(category.isActive).toBe(true);
      expect(category.createdAt.toISOString()).toBe(now.toISOString());
      expect(category.updatedAt.toISOString()).toBe(now.toISOString());
    }

    // Stores: active, with no assigned manager.
    const stores = await StoreModel.find().sort({ slug: 1 }).lean();
    expect(stores).toHaveLength(5);
    for (const store of stores) {
      expect(store.isActive).toBe(true);
      expect(store.manager ?? null).toBeNull();
      expect(store.createdAt.toISOString()).toBe(now.toISOString());
    }

    // Products: linked to the right store/category ids, active, deterministic createdAt.
    const storeBySlug = new Map(stores.map((store) => [store.slug, store._id]));
    const categoryBySlug = new Map(categories.map((category) => [category.slug, category._id]));
    for (const [index, seed] of SEED_PRODUCTS.entries()) {
      const product = await ProductModel.findOne({ slug: seed.slug }).lean();
      expect(product).not.toBeNull();
      expect(String(product?.store)).toBe(String(storeBySlug.get(seed.store)));
      expect(String(product?.category)).toBe(String(categoryBySlug.get(seed.category)));
      expect(product?.isActive).toBe(true);
      expect(product?.createdBy ?? null).toBeNull();
      expect(product?.images).toEqual([...seed.images]);
      expect(product?.regularPrice).toBe(seed.regularPrice);
      expect(product?.discountedPrice ?? null).toBe(seed.discountedPrice);
      expect(product?.stock).toBe(seed.stock);
      expect(product?.createdAt.toISOString()).toBe(
        new Date(CATALOGUE_EPOCH_MS + index * PRODUCT_SPACING_MS).toISOString(),
      );
      expect(product?.updatedAt.toISOString()).toBe(
        new Date(CATALOGUE_EPOCH_MS + index * PRODUCT_SPACING_MS).toISOString(),
      );
    }
  });

  it("is idempotent: a second run leaves every document and timestamp untouched", async () => {
    await seedCatalogue(new Date("2026-05-01T10:00:00.000Z"));

    const snapshot = async () => ({
      categories: await CategoryModel.find().sort({ slug: 1 }).lean(),
      stores: await StoreModel.find().sort({ slug: 1 }).lean(),
      products: await ProductModel.find().sort({ slug: 1 }).lean(),
    });
    const before = await snapshot();

    const result = await seedCatalogue(new Date("2026-06-01T10:00:00.000Z"));

    expect(result).toEqual({
      categories: { created: 0, updated: 0, unchanged: 8, total: 8 },
      stores: { created: 0, updated: 0, unchanged: 5, total: 5 },
      products: { created: 0, updated: 0, unchanged: 40, total: 40 },
    });

    const after = await snapshot();
    expect(after).toEqual(before);
    expect(await CategoryModel.countDocuments()).toBe(8);
    expect(await StoreModel.countDocuments()).toBe(5);
    expect(await ProductModel.countDocuments()).toBe(40);
  });

  it("repairs drifted documents in place, preserving ids and product creation times", async () => {
    const created = new Date("2026-05-01T10:00:00.000Z");
    await seedCatalogue(created);

    const tomatoBefore = await ProductModel.findOne({ slug: "fresh-tomatoes" }).lean();
    const appleBefore = await ProductModel.findOne({ slug: "red-apples" }).lean();
    const categoryBefore = await CategoryModel.findOne({ slug: "fresh-fruits" }).lean();
    const storeBefore = await StoreModel.findOne({ slug: "shonali-bazar" }).lean();
    const otherStore = await StoreModel.findOne({ slug: "padma-fresh-market" }).lean();
    expect(tomatoBefore).not.toBeNull();
    expect(appleBefore).not.toBeNull();
    expect(categoryBefore).not.toBeNull();
    expect(storeBefore).not.toBeNull();
    expect(otherStore).not.toBeNull();

    // Drift several fields using raw collection writes (bypasses Mongoose casting/timestamps).
    await ProductModel.collection.updateOne(
      { slug: "fresh-tomatoes" },
      {
        $set: {
          name: "Tampered Tomatoes",
          description: "tampered",
          regularPrice: 999999,
          discountedPrice: null,
          stock: 1,
          images: [],
          isActive: false,
          store: otherStore!._id,
        },
      },
    );
    await CategoryModel.collection.updateOne(
      { slug: "fresh-fruits" },
      { $set: { name: "Tampered Fruits", sortOrder: 99, isActive: false, icon: "banana" } },
    );
    await StoreModel.collection.updateOne(
      { slug: "shonali-bazar" },
      { $set: { phone: "+880 1000-000000", isActive: false, openingHours: null } },
    );

    const repairedAt = new Date("2026-06-01T10:00:00.000Z");
    const result = await seedCatalogue(repairedAt);

    expect(result).toEqual({
      categories: { created: 0, updated: 1, unchanged: 7, total: 8 },
      stores: { created: 0, updated: 1, unchanged: 4, total: 5 },
      products: { created: 0, updated: 1, unchanged: 39, total: 40 },
    });

    const tomatoSeed = SEED_PRODUCTS.find((product) => product.slug === "fresh-tomatoes")!;
    const tomatoAfter = await ProductModel.findOne({ slug: "fresh-tomatoes" }).lean();
    expect(String(tomatoAfter?._id)).toBe(String(tomatoBefore?._id));
    expect(tomatoAfter?.createdAt.toISOString()).toBe(tomatoBefore?.createdAt.toISOString());
    expect(tomatoAfter?.updatedAt.toISOString()).toBe(repairedAt.toISOString());
    expect(tomatoAfter).toMatchObject({
      name: tomatoSeed.name,
      description: tomatoSeed.description,
      regularPrice: tomatoSeed.regularPrice,
      discountedPrice: tomatoSeed.discountedPrice,
      stock: tomatoSeed.stock,
      images: [...tomatoSeed.images],
      isActive: true,
    });
    expect(String(tomatoAfter?.store)).toBe(String(storeBefore?._id));

    // Untouched products keep their original timestamps and ids.
    const appleAfter = await ProductModel.findOne({ slug: "red-apples" }).lean();
    expect(String(appleAfter?._id)).toBe(String(appleBefore?._id));
    expect(appleAfter?.updatedAt.toISOString()).toBe(appleBefore?.updatedAt.toISOString());
    expect(appleAfter?.createdAt.toISOString()).toBe(appleBefore?.createdAt.toISOString());

    const categorySeed = SEED_CATEGORIES.find((category) => category.slug === "fresh-fruits")!;
    const categoryAfter = await CategoryModel.findOne({ slug: "fresh-fruits" }).lean();
    expect(String(categoryAfter?._id)).toBe(String(categoryBefore?._id));
    expect(categoryAfter).toMatchObject({
      name: categorySeed.name,
      sortOrder: categorySeed.sortOrder,
      icon: categorySeed.icon,
      isActive: true,
    });
    expect(categoryAfter?.createdAt.toISOString()).toBe(created.toISOString());
    expect(categoryAfter?.updatedAt.toISOString()).toBe(repairedAt.toISOString());

    const storeSeed = SEED_STORES.find((store) => store.slug === "shonali-bazar")!;
    const storeAfter = await StoreModel.findOne({ slug: "shonali-bazar" }).lean();
    expect(String(storeAfter?._id)).toBe(String(storeBefore?._id));
    expect(storeAfter).toMatchObject({
      phone: storeSeed.phone,
      openingHours: storeSeed.openingHours,
      isActive: true,
    });
    expect(storeAfter?.updatedAt.toISOString()).toBe(repairedAt.toISOString());

    // A third run has nothing left to repair.
    const third = await seedCatalogue(new Date("2026-07-01T10:00:00.000Z"));
    expect(third).toEqual({
      categories: { created: 0, updated: 0, unchanged: 8, total: 8 },
      stores: { created: 0, updated: 0, unchanged: 5, total: 5 },
      products: { created: 0, updated: 0, unchanged: 40, total: 40 },
    });
  });

  it("never deletes or modifies documents that are not part of the seed", async () => {
    await seedCatalogue(new Date("2026-05-01T10:00:00.000Z"));

    const customCategory = await createCategory({ slug: "custom-category", name: "Custom Category" });
    const customStore = await createStore({ slug: "custom-store", name: "Custom Store" });
    const customProduct = await createProduct({
      slug: "custom-product",
      store: customStore._id,
      category: customCategory._id,
      name: "Custom Product",
      regularPrice: 12345,
    });

    const result = await seedCatalogue(new Date("2026-06-01T10:00:00.000Z"));

    expect(result).toEqual({
      categories: { created: 0, updated: 0, unchanged: 8, total: 8 },
      stores: { created: 0, updated: 0, unchanged: 5, total: 5 },
      products: { created: 0, updated: 0, unchanged: 40, total: 40 },
    });

    expect(await CategoryModel.countDocuments()).toBe(9);
    expect(await StoreModel.countDocuments()).toBe(6);
    expect(await ProductModel.countDocuments()).toBe(41);
    expect(await CategoryModel.findById(customCategory._id)).toMatchObject({ name: "Custom Category" });
    expect(await StoreModel.findById(customStore._id)).toMatchObject({ name: "Custom Store" });
    expect(await ProductModel.findById(customProduct._id)).toMatchObject({
      name: "Custom Product",
      regularPrice: 12345,
    });
  });

  it("feeds the public catalogue APIs with consistent live data", async () => {
    await seedCatalogue(new Date("2026-05-01T10:00:00.000Z"));

    // --- Products list -------------------------------------------------------
    const all = await request(app).get("/api/products?limit=48").expect(200);
    expect(all.body.meta).toEqual({ page: 1, limit: 48, total: 40, totalPages: 1 });
    expect(all.body.data.products).toHaveLength(40);

    const inStock = await request(app).get("/api/products?inStock=true&limit=48").expect(200);
    expect(inStock.body.meta.total).toBe(36);

    const discounted = await request(app).get("/api/products?discounted=true&limit=48").expect(200);
    expect(discounted.body.meta.total).toBe(24);

    const offers = await request(app)
      .get("/api/products?discounted=true&inStock=true&sort=discount&limit=4")
      .expect(200);
    // 24 discounted products, minus the two discounted items that are out of stock.
    expect(offers.body.meta.total).toBe(22);
    const offerItems = offers.body.data.products as Array<{
      slug: string;
      discountPercent: number;
      inStock: boolean;
      discountedPrice: number;
      effectivePrice: number;
    }>;
    expect(offerItems).toHaveLength(4);
    for (const item of offerItems) {
      expect(item.inStock).toBe(true);
      expect(item.discountPercent).toBeGreaterThan(0);
      expect(item.effectivePrice).toBe(item.discountedPrice);
    }
    // Deepest active discounts first: 18%, 17%, then two 14% items (newest catalogue entry first).
    expect(offerItems.map((item) => item.slug)).toEqual([
      "himsagar-mangoes",
      "ripe-bananas",
      "red-chilli-powder",
      "sweet-carrots",
    ]);
    expect(offerItems.map((item) => item.discountPercent)).toEqual([18, 17, 14, 14]);

    const featured = await request(app)
      .get("/api/products?sort=featured&inStock=true&limit=8")
      .expect(200);
    const featuredItems = featured.body.data.products as Array<{ inStock: boolean; slug: string }>;
    expect(featuredItems).toHaveLength(8);
    expect(featuredItems.every((item) => item.inStock)).toBe(true);
    // Highest possible featured score (in-stock, discounted, imaged, stock >= 15) ranks first.
    const firstFeatured = featuredItems[0]!;
    const firstSeed = SEED_PRODUCTS.find((product) => product.slug === firstFeatured.slug)!;
    expect(firstSeed.discountedPrice).not.toBeNull();
    expect(firstSeed.stock).toBeGreaterThanOrEqual(15);

    const newest = await request(app).get("/api/products?sort=newest&limit=3").expect(200);
    expect((newest.body.data.products as Array<{ slug: string }>).map((item) => item.slug)).toEqual(
      SEED_PRODUCTS.slice(-3)
        .map((product) => product.slug)
        .reverse(),
    );

    // Filters.
    const staples = await request(app).get("/api/products?category=rice-atta-dal&limit=48").expect(200);
    expect(staples.body.meta.total).toBe(5);
    expect(
      (staples.body.data.products as Array<{ category: { slug: string } }>).every(
        (item) => item.category.slug === "rice-atta-dal",
      ),
    ).toBe(true);

    const karnaphuli = await request(app).get("/api/products?store=karnaphuli-family-store").expect(200);
    expect(karnaphuli.body.meta.total).toBe(5);

    // "rice" appears in two product names and in two descriptions; name matches rank first.
    const search = await request(app).get("/api/products?q=rice&limit=48").expect(200);
    expect((search.body.data.products as Array<{ slug: string }>).map((item) => item.slug)).toEqual([
      "chinigura-aromatic-rice",
      "miniket-rice",
      "deshi-ghee",
      "tok-doi",
    ]);

    // Price filter on effective price.
    const expectedUnder6000 = SEED_PRODUCTS.filter(
      (product) => product.stock > 0 && effectivePrice(product) <= 6000,
    ).length;
    const affordable = await request(app)
      .get("/api/products?inStock=true&maxPrice=6000&limit=48")
      .expect(200);
    expect(affordable.body.meta.total).toBe(expectedUnder6000);

    // --- Categories ----------------------------------------------------------
    const categories = await request(app).get("/api/categories").expect(200);
    const categoryItems = categories.body.data.categories as Array<{
      slug: string;
      productCount: number;
      icon: string;
      imageUrl: string;
    }>;
    expect(categoryItems.map((category) => category.slug)).toEqual(
      SEED_CATEGORIES.map((category) => category.slug),
    );
    expect(categoryItems.every((category) => category.productCount === 5)).toBe(true);
    expect(categoryItems.reduce((sum, category) => sum + category.productCount, 0)).toBe(40);
    expect(categoryItems.every((category) => typeof category.icon === "string" && category.imageUrl.startsWith("https://"))).toBe(true);

    // --- Stores --------------------------------------------------------------
    const stores = await request(app).get("/api/stores").expect(200);
    const storeItems = stores.body.data.stores as Array<{
      slug: string;
      productCount: number;
      inStockCount: number;
      categoryCount: number;
    }>;
    // Popular = most products first; ties broken by name.
    expect(storeItems.map((store) => store.slug)).toEqual([
      "meghna-daily-grocers",
      "padma-fresh-market",
      "shonali-bazar",
      "jamuna-organic-hub",
      "karnaphuli-family-store",
    ]);
    expect(storeItems.reduce((sum, store) => sum + store.productCount, 0)).toBe(40);
    expect(storeItems.reduce((sum, store) => sum + store.inStockCount, 0)).toBe(36);
    expect(Object.fromEntries(storeItems.map((store) => [store.slug, store.productCount]))).toEqual({
      "meghna-daily-grocers": 9,
      "padma-fresh-market": 9,
      "shonali-bazar": 9,
      "jamuna-organic-hub": 8,
      "karnaphuli-family-store": 5,
    });
    expect(Object.fromEntries(storeItems.map((store) => [store.slug, store.inStockCount]))).toEqual({
      "meghna-daily-grocers": 8,
      "padma-fresh-market": 8,
      "shonali-bazar": 8,
      "jamuna-organic-hub": 7,
      "karnaphuli-family-store": 5,
    });

    const storesByName = await request(app).get("/api/stores?sort=name").expect(200);
    expect(
      (storesByName.body.data.stores as Array<{ slug: string }>).map((store) => store.slug),
    ).toEqual([
      "jamuna-organic-hub",
      "karnaphuli-family-store",
      "meghna-daily-grocers",
      "padma-fresh-market",
      "shonali-bazar",
    ]);

    // --- Product detail ------------------------------------------------------
    const detail = await request(app).get("/api/products/fresh-tomatoes").expect(200);
    expect(detail.body.data.product).toMatchObject({
      name: "Fresh Tomatoes",
      slug: "fresh-tomatoes",
      regularPrice: 6000,
      discountedPrice: 5200,
      effectivePrice: 5200,
      discountPercent: 13,
      inStock: true,
      unit: "1 kg",
      category: { name: "Fresh Vegetables", slug: "fresh-vegetables" },
      store: {
        name: "Shonali Bazar",
        slug: "shonali-bazar",
        phone: "+880 1711-000101",
        address: "House 27, Road 8, Dhanmondi, Dhaka 1209",
      },
    });
    expect(detail.body.data.product.images).toHaveLength(2);
    const related = detail.body.data.related as Array<{ slug: string; category: { slug: string } }>;
    expect(related).toHaveLength(4);
    expect(related.every((item) => item.category.slug === "fresh-vegetables")).toBe(true);
    expect(related.some((item) => item.slug === "fresh-tomatoes")).toBe(false);

    // Out-of-stock product detail still renders, flagged as unavailable.
    const outOfStock = await request(app).get("/api/products/green-capsicum").expect(200);
    expect(outOfStock.body.data.product).toMatchObject({
      name: "Green Capsicum",
      inStock: false,
      stock: 0,
    });

    // --- Store detail --------------------------------------------------------
    const storeDetail = await request(app).get("/api/stores/shonali-bazar").expect(200);
    expect(storeDetail.body.data.store).toMatchObject({
      name: "Shonali Bazar",
      slug: "shonali-bazar",
      address: "House 27, Road 8, Dhanmondi, Dhaka 1209",
      phone: "+880 1711-000101",
      openingHours: "Daily · 8:00 AM – 10:00 PM",
      productCount: 9,
      inStockCount: 8,
      categoryCount: 8,
    });
  });
});

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repoRoot = resolve(serverRoot, "..");
const tsxCli = resolve(repoRoot, "node_modules/tsx/dist/cli.mjs");
const seedScript = resolve(serverRoot, "src/seed/seed-catalogue.ts");

function runSeedCli(env: Record<string, string | undefined>): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [tsxCli, seedScript], {
      cwd: serverRoot,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({ code, stdout, stderr });
    });
  });
}

function expectedSeedReport(counts: {
  categories: [number, number, number];
  stores: [number, number, number];
  products: [number, number, number];
}): string {
  const line = (label: string, [created, updated, unchanged]: [number, number, number]) =>
    `  ${label}: ${created} created, ${updated} updated, ${unchanged} unchanged`;
  return [
    "Demo catalogue seeded:",
    line("categories", counts.categories),
    line("stores", counts.stores),
    line("products", counts.products),
  ].join("\n");
}

describe("seed:catalogue CLI", () => {
  const baseUri = injectMongoUri() ?? process.env.MONGODB_URI ?? "";
  const dbName = `nb_seed_catalogue_cli_${randomBytes(4).toString("hex")}`;
  const cliUrl = new URL(baseUri);
  cliUrl.pathname = `/${dbName}`;
  const cliUri = cliUrl.toString();

  it(
    "creates the demo catalogue, reports an up-to-date second run and repairs drift on a third run",
    async () => {
      const connection = await mongoose.createConnection(cliUri).asPromise();
      try {
        const first = await runSeedCli({ MONGODB_URI: cliUri });
        expect(first.stderr.trim()).toBe("");
        expect(first.code).toBe(0);
        expect(first.stdout.trim()).toBe(
          expectedSeedReport({
            categories: [8, 0, 0],
            stores: [5, 0, 0],
            products: [40, 0, 0],
          }),
        );

        const products = connection.collection("products");
        const categories = connection.collection("categories");
        const stores = connection.collection("stores");
        expect(await categories.countDocuments()).toBe(8);
        expect(await stores.countDocuments()).toBe(5);
        expect(await products.countDocuments()).toBe(40);

        const tomato = await products.findOne({ slug: "fresh-tomatoes" });
        expect(tomato).not.toBeNull();
        expect(tomato?.store).toBeInstanceOf(mongoose.Types.ObjectId);
        expect(tomato?.category).toBeInstanceOf(mongoose.Types.ObjectId);
        expect(tomato?.images).toHaveLength(2);
        expect(tomato?.isActive).toBe(true);
        expect((tomato?.createdAt as Date).toISOString()).toBe(
          new Date(CATALOGUE_EPOCH_MS).toISOString(),
        );
        const originalCreatedAt = tomato?.createdAt as Date;

        // Second run: nothing changes and the CLI says so.
        const second = await runSeedCli({ MONGODB_URI: cliUri });
        expect(second.stderr.trim()).toBe("");
        expect(second.code).toBe(0);
        expect(second.stdout.trim()).toBe(
          `${expectedSeedReport({
            categories: [0, 0, 8],
            stores: [0, 0, 5],
            products: [0, 0, 40],
          })}\nDemo catalogue already up to date.`,
        );

        // Drift a single product directly in MongoDB, then re-run.
        await products.updateOne({ slug: "red-potatoes" }, { $set: { stock: 999, name: "Drifted" } });

        const third = await runSeedCli({ MONGODB_URI: cliUri });
        expect(third.stderr.trim()).toBe("");
        expect(third.code).toBe(0);
        expect(third.stdout.trim()).toBe(
          expectedSeedReport({
            categories: [0, 0, 8],
            stores: [0, 0, 5],
            products: [0, 1, 39],
          }),
        );
        expect(third.stdout).not.toContain("already up to date");

        const repaired = await products.findOne({ slug: "red-potatoes" });
        expect(repaired).toMatchObject({ name: "Red Potatoes", stock: 80 });
        expect(await products.countDocuments()).toBe(40);
        expect(await categories.countDocuments()).toBe(8);
        expect(await stores.countDocuments()).toBe(5);

        const tomatoAfter = await products.findOne({ slug: "fresh-tomatoes" });
        expect(String(tomatoAfter?._id)).toBe(String(tomato?._id));
        expect((tomatoAfter?.createdAt as Date).toISOString()).toBe(originalCreatedAt.toISOString());
      } finally {
        // The CLI test uses its own uniquely named database on the in-memory
        // server; avoid concurrent dropDatabase calls (see helpers/database.ts).
        await connection.close();
      }
    },
    90_000,
  );
});
