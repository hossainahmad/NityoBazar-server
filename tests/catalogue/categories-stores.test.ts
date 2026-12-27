import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import {
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from "../helpers/database.js";
import {
  SAMPLE_IMAGE,
  createCategory,
  createProduct,
  createStore,
} from "../helpers/catalogue.js";

const app = createApp();

describe("public catalogue — categories API", () => {
  beforeAll(async () => {
    await connectTestDatabase("catalogue_categories");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("returns an empty list when no categories exist", async () => {
    const response = await request(app).get("/api/categories").expect(200);

    expect(response.body).toEqual({ success: true, data: { categories: [] } });
  });

  it("lists active categories in merchandising order with live product counts", async () => {
    const vegetables = await createCategory({
      slug: "fresh-vegetables",
      name: "Fresh Vegetables",
      description: "Farm-fresh vegetables picked for today's kitchen.",
      imageUrl: SAMPLE_IMAGE,
      icon: "carrot",
      sortOrder: 1,
    });
    const fruits = await createCategory({
      slug: "fresh-fruits",
      name: "Fresh Fruits",
      sortOrder: 1,
    });
    const dairy = await createCategory({
      slug: "dairy-eggs",
      name: "Dairy & Eggs",
      sortOrder: 0,
    });
    const hidden = await createCategory({
      slug: "hidden-category",
      name: "Hidden Category",
      sortOrder: 0,
      isActive: false,
    });

    const activeStore = await createStore({ slug: "active-store" });
    const inactiveStore = await createStore({ slug: "inactive-store", isActive: false });

    // Counted: two active products in an active store (stock level is irrelevant for the count).
    await createProduct({
      slug: "tomatoes",
      store: activeStore._id,
      category: vegetables._id,
      stock: 10,
    });
    await createProduct({
      slug: "capsicum",
      store: activeStore._id,
      category: vegetables._id,
      stock: 0,
    });
    // Not counted: inactive product, product of an inactive store.
    await createProduct({
      slug: "inactive-veg",
      store: activeStore._id,
      category: vegetables._id,
      isActive: false,
    });
    await createProduct({
      slug: "veg-hidden-store",
      store: inactiveStore._id,
      category: vegetables._id,
    });
    // Fruit: one visible product (out of stock still counts as a listed product).
    await createProduct({
      slug: "bananas",
      store: activeStore._id,
      category: fruits._id,
      stock: 0,
    });
    // Hidden category product must not leak into any count.
    await createProduct({
      slug: "hidden-product",
      store: activeStore._id,
      category: hidden._id,
    });

    const response = await request(app).get("/api/categories").expect(200);

    expect(response.body).toEqual({
      success: true,
      data: {
        categories: [
          {
            id: dairy._id.toString(),
            name: "Dairy & Eggs",
            slug: "dairy-eggs",
            description: null,
            imageUrl: null,
            icon: null,
            sortOrder: 0,
            productCount: 0,
          },
          {
            id: fruits._id.toString(),
            name: "Fresh Fruits",
            slug: "fresh-fruits",
            description: null,
            imageUrl: null,
            icon: null,
            sortOrder: 1,
            productCount: 1,
          },
          {
            id: vegetables._id.toString(),
            name: "Fresh Vegetables",
            slug: "fresh-vegetables",
            description: "Farm-fresh vegetables picked for today's kitchen.",
            imageUrl: SAMPLE_IMAGE,
            icon: "carrot",
            sortOrder: 1,
            productCount: 2,
          },
        ],
      },
    });
  });

  it("orders categories with equal sort order by name", async () => {
    await createCategory({ slug: "zebra", name: "Zebra Foods", sortOrder: 2 });
    await createCategory({ slug: "alpha", name: "Alpha Foods", sortOrder: 2 });
    await createCategory({ slug: "first", name: "First Foods", sortOrder: 1 });

    const response = await request(app).get("/api/categories").expect(200);
    const slugs = (response.body.data.categories as { slug: string }[]).map((item) => item.slug);

    expect(slugs).toEqual(["first", "alpha", "zebra"]);
  });
});

describe("public catalogue — stores API", () => {
  beforeAll(async () => {
    await connectTestDatabase("catalogue_stores");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  interface StoreFixture {
    categories: {
      vegetables: Awaited<ReturnType<typeof createCategory>>;
      fruits: Awaited<ReturnType<typeof createCategory>>;
      hidden: Awaited<ReturnType<typeof createCategory>>;
    };
    stores: {
      padma: Awaited<ReturnType<typeof createStore>>;
      meghna: Awaited<ReturnType<typeof createStore>>;
      shonali: Awaited<ReturnType<typeof createStore>>;
      alpha: Awaited<ReturnType<typeof createStore>>;
      hidden: Awaited<ReturnType<typeof createStore>>;
    };
  }

  /**
   * Store statistics fixture:
   * - Meghna Daily Grocers: 4 products (3 in stock), 2 categories
   * - Padma Fresh Market:  4 products (4 in stock), 2 categories
   * - Shonali Bazar:       3 products (2 in stock), 2 categories
   * - Alpha Grocers:       0 products, 0 categories
   * - Hidden Store (inactive): excluded even though it has products
   */
  async function seedStores(): Promise<StoreFixture> {
    const vegetables = await createCategory({ slug: "fresh-vegetables", name: "Fresh Vegetables" });
    const fruits = await createCategory({ slug: "fresh-fruits", name: "Fresh Fruits" });
    const hidden = await createCategory({ slug: "hidden", name: "Hidden", isActive: false });

    const padma = await createStore({
      slug: "padma-fresh-market",
      name: "Padma Fresh Market",
      description: "Mohammadpur's go-to market for seasonal fruit and pantry staples.",
      coverUrl: SAMPLE_IMAGE,
      logoUrl: null,
      address: "12/A Tajmahal Road, Mohammadpur, Dhaka 1207",
      phone: "+880 1711-000102",
      openingHours: "Daily · 7:00 AM – 11:00 PM",
    });
    const meghna = await createStore({
      slug: "meghna-daily-grocers",
      name: "Meghna Daily Grocers",
    });
    const shonali = await createStore({ slug: "shonali-bazar", name: "Shonali Bazar" });
    const alpha = await createStore({ slug: "alpha-grocers", name: "Alpha Grocers" });
    const hiddenStore = await createStore({
      slug: "hidden-store",
      name: "Hidden Store",
      isActive: false,
    });

    // Padma: 4 active products across 2 categories, all in stock.
    await createProduct({ slug: "padma-1", store: padma._id, category: vegetables._id, stock: 5 });
    await createProduct({ slug: "padma-2", store: padma._id, category: vegetables._id, stock: 1 });
    await createProduct({ slug: "padma-3", store: padma._id, category: fruits._id, stock: 8 });
    await createProduct({ slug: "padma-4", store: padma._id, category: fruits._id, stock: 2 });
    // Padma hidden extras: inactive product and product in an inactive category are never counted.
    await createProduct({
      slug: "padma-inactive",
      store: padma._id,
      category: fruits._id,
      stock: 9,
      isActive: false,
    });
    await createProduct({ slug: "padma-hidden-cat", store: padma._id, category: hidden._id, stock: 9 });

    // Meghna: 4 active products across 2 categories, one out of stock.
    await createProduct({ slug: "meghna-1", store: meghna._id, category: vegetables._id, stock: 4 });
    await createProduct({ slug: "meghna-2", store: meghna._id, category: vegetables._id, stock: 6 });
    await createProduct({ slug: "meghna-3", store: meghna._id, category: fruits._id, stock: 0 });
    await createProduct({ slug: "meghna-4", store: meghna._id, category: fruits._id, stock: 3 });

    // Shonali: 3 active products across 2 categories, one out of stock.
    await createProduct({ slug: "shonali-1", store: shonali._id, category: vegetables._id, stock: 7 });
    await createProduct({ slug: "shonali-2", store: shonali._id, category: vegetables._id, stock: 0 });
    await createProduct({ slug: "shonali-3", store: shonali._id, category: fruits._id, stock: 2 });

    // Hidden store: active products that must never affect public statistics.
    await createProduct({ slug: "hidden-1", store: hiddenStore._id, category: vegetables._id, stock: 9 });

    return { categories: { vegetables, fruits, hidden }, stores: { padma, meghna, shonali, alpha, hidden: hiddenStore } };
  }

  function namesOf(response: request.Response): string[] {
    return (response.body.data.stores as { name: string }[]).map((store) => store.name);
  }

  it("returns an empty list when no stores exist", async () => {
    const response = await request(app).get("/api/stores").expect(200);

    expect(response.body).toEqual({ success: true, data: { stores: [] } });
  });

  it("lists active stores ordered by popularity with full public fields and statistics", async () => {
    const fixture = await seedStores();

    const response = await request(app).get("/api/stores").expect(200);

    expect(Object.keys(response.body).sort()).toEqual(["data", "success"]);
    expect(response.body.data.stores).toEqual([
      {
        id: fixture.stores.meghna._id.toString(),
        name: "Meghna Daily Grocers",
        slug: "meghna-daily-grocers",
        description: null,
        logoUrl: null,
        coverUrl: null,
        address: "House 1, Road 2, Dhanmondi, Dhaka 1209",
        phone: "+880 1711-000000",
        openingHours: "Daily · 8:00 AM – 10:00 PM",
        productCount: 4,
        inStockCount: 3,
        categoryCount: 2,
      },
      {
        id: fixture.stores.padma._id.toString(),
        name: "Padma Fresh Market",
        slug: "padma-fresh-market",
        description: "Mohammadpur's go-to market for seasonal fruit and pantry staples.",
        logoUrl: null,
        coverUrl: SAMPLE_IMAGE,
        address: "12/A Tajmahal Road, Mohammadpur, Dhaka 1207",
        phone: "+880 1711-000102",
        openingHours: "Daily · 7:00 AM – 11:00 PM",
        productCount: 4,
        inStockCount: 4,
        categoryCount: 2,
      },
      {
        id: fixture.stores.shonali._id.toString(),
        name: "Shonali Bazar",
        slug: "shonali-bazar",
        description: null,
        logoUrl: null,
        coverUrl: null,
        address: "House 1, Road 2, Dhanmondi, Dhaka 1209",
        phone: "+880 1711-000000",
        openingHours: "Daily · 8:00 AM – 10:00 PM",
        productCount: 3,
        inStockCount: 2,
        categoryCount: 2,
      },
      {
        id: fixture.stores.alpha._id.toString(),
        name: "Alpha Grocers",
        slug: "alpha-grocers",
        description: null,
        logoUrl: null,
        coverUrl: null,
        address: "House 1, Road 2, Dhanmondi, Dhaka 1209",
        phone: "+880 1711-000000",
        openingHours: "Daily · 8:00 AM – 10:00 PM",
        productCount: 0,
        inStockCount: 0,
        categoryCount: 0,
      },
    ]);
  });

  it("supports sorting by name and limiting the number of stores", async () => {
    await seedStores();

    const byName = await request(app).get("/api/stores?sort=name").expect(200);
    expect(namesOf(byName)).toEqual([
      "Alpha Grocers",
      "Meghna Daily Grocers",
      "Padma Fresh Market",
      "Shonali Bazar",
    ]);

    const topTwo = await request(app).get("/api/stores?sort=popular&limit=2").expect(200);
    expect(namesOf(topTwo)).toEqual(["Meghna Daily Grocers", "Padma Fresh Market"]);

    const defaultLimit = await request(app).get("/api/stores").expect(200);
    expect(namesOf(defaultLimit)).toHaveLength(4);

    const maxLimit = await request(app).get("/api/stores?limit=48").expect(200);
    expect(namesOf(maxLimit)).toHaveLength(4);
  });

  const invalidStoreQueries: Array<[string, string, string]> = [
    ["an unknown sort option", "sort=richest", "sort"],
    ["a zero limit", "limit=0", "limit"],
    ["a limit above 48", "limit=49", "limit"],
    ["a non-numeric limit", "limit=all", "limit"],
  ];

  it.each(invalidStoreQueries)("rejects %s with 422 VALIDATION_ERROR", async (_label, query, path) => {
    const response = await request(app).get(`/api/stores?${query}`).expect(422);

    expect(response.body.success).toBe(false);
    expect(response.body.error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "The request contains invalid data.",
    });
    expect(response.body.error.details.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path })]),
    );
  });

  describe("GET /api/stores/:slug", () => {
    it("returns the public store profile with live statistics", async () => {
      const fixture = await seedStores();

      const response = await request(app).get("/api/stores/padma-fresh-market").expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          store: {
            id: fixture.stores.padma._id.toString(),
            name: "Padma Fresh Market",
            slug: "padma-fresh-market",
            description: "Mohammadpur's go-to market for seasonal fruit and pantry staples.",
            logoUrl: null,
            coverUrl: SAMPLE_IMAGE,
            address: "12/A Tajmahal Road, Mohammadpur, Dhaka 1207",
            phone: "+880 1711-000102",
            openingHours: "Daily · 7:00 AM – 11:00 PM",
            productCount: 4,
            inStockCount: 4,
            categoryCount: 2,
          },
        },
      });
    });

    it("matches store slugs case-insensitively", async () => {
      await seedStores();

      const response = await request(app).get("/api/stores/Shonali-Bazar").expect(200);
      expect(response.body.data.store).toMatchObject({
        slug: "shonali-bazar",
        productCount: 3,
        inStockCount: 2,
        categoryCount: 2,
      });
    });

    it("returns 404 STORE_NOT_FOUND for unknown or inactive stores", async () => {
      await seedStores();

      for (const slug of ["does-not-exist", "hidden-store"]) {
        const response = await request(app).get(`/api/stores/${slug}`).expect(404);
        expect(response.body).toEqual({
          success: false,
          error: { code: "STORE_NOT_FOUND", message: "Store not found." },
        });
      }
    });

    it("rejects slugs with invalid characters with 422 VALIDATION_ERROR", async () => {
      const response = await request(app).get("/api/stores/not_a_slug").expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.details.issues).toEqual([
        expect.objectContaining({ path: "slug" }),
      ]);
    });
  });
});
