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

function listProducts(query = ""): request.Test {
  return request(app).get(`/api/products${query}`);
}

function slugsOf(response: request.Response): string[] {
  return (response.body.data.products as { slug: string }[]).map((product) => product.slug);
}

describe("public catalogue — products API", () => {
  beforeAll(async () => {
    await connectTestDatabase("catalogue_products");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("GET /api/products", () => {
    it("returns an empty page with zeroed meta when there are no products", async () => {
      const response = await listProducts().expect(200);

      expect(response.body).toEqual({
        success: true,
        data: { products: [] },
        meta: { page: 1, limit: 12, total: 0, totalPages: 0 },
      });
    });

    it("returns visible products with the documented card shape and pagination meta", async () => {
      const category = await createCategory({
        slug: "fresh-vegetables",
        name: "Fresh Vegetables",
      });
      const store = await createStore({ slug: "shonali-bazar", name: "Shonali Bazar" });
      const tomatoes = await createProduct({
        slug: "fresh-tomatoes",
        store: store._id,
        category: category._id,
        name: "Fresh Tomatoes",
        description: "Firm, ripe deshi tomatoes for curries and salads.",
        unit: "1 kg",
        regularPrice: 6000,
        discountedPrice: 5200,
        stock: 40,
        lowStockThreshold: 10,
      });

      const response = await listProducts().expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          products: [
            {
              id: tomatoes._id.toString(),
              name: "Fresh Tomatoes",
              slug: "fresh-tomatoes",
              description: "Firm, ripe deshi tomatoes for curries and salads.",
              images: [SAMPLE_IMAGE],
              unit: "1 kg",
              regularPrice: 6000,
              discountedPrice: 5200,
              effectivePrice: 5200,
              discountPercent: 13,
              stock: 40,
              inStock: true,
              lowStock: false,
              category: {
                id: category._id.toString(),
                name: "Fresh Vegetables",
                slug: "fresh-vegetables",
              },
              store: { id: store._id.toString(), name: "Shonali Bazar", slug: "shonali-bazar" },
              createdAt: tomatoes.createdAt.toISOString(),
              updatedAt: tomatoes.updatedAt.toISOString(),
            },
          ],
        },
        meta: { page: 1, limit: 12, total: 1, totalPages: 1 },
      });
    });

    it("never exposes inactive products, inactive stores or inactive categories", async () => {
      const activeCategory = await createCategory({ slug: "active-category" });
      const inactiveCategory = await createCategory({ slug: "inactive-category", isActive: false });
      const activeStore = await createStore({ slug: "active-store" });
      const inactiveStore = await createStore({ slug: "inactive-store", isActive: false });

      await createProduct({
        slug: "visible-product",
        store: activeStore._id,
        category: activeCategory._id,
      });
      await createProduct({
        slug: "inactive-product",
        store: activeStore._id,
        category: activeCategory._id,
        isActive: false,
      });
      await createProduct({
        slug: "product-of-inactive-store",
        store: inactiveStore._id,
        category: activeCategory._id,
      });
      await createProduct({
        slug: "product-of-inactive-category",
        store: activeStore._id,
        category: inactiveCategory._id,
      });

      const response = await listProducts().expect(200);

      expect(slugsOf(response)).toEqual(["visible-product"]);
      expect(response.body.meta).toEqual({ page: 1, limit: 12, total: 1, totalPages: 1 });

      // Filtering by a hidden store/category yields no results rather than leaking data.
      const hiddenStore = await listProducts("?store=inactive-store").expect(200);
      expect(slugsOf(hiddenStore)).toEqual([]);
      const hiddenCategory = await listProducts("?category=inactive-category").expect(200);
      expect(slugsOf(hiddenCategory)).toEqual([]);
    });

    it("computes discount and stock flags from live product data", async () => {
      const category = await createCategory({ slug: "pantry" });
      const store = await createStore({ slug: "store" });

      await createProduct({
        slug: "discounted",
        store: store._id,
        category: category._id,
        regularPrice: 10000,
        discountedPrice: 7500,
        stock: 20,
        lowStockThreshold: 5,
      });
      await createProduct({
        slug: "no-discount",
        store: store._id,
        category: category._id,
        regularPrice: 8000,
        discountedPrice: null,
        stock: 5,
        lowStockThreshold: 5,
      });
      await createProduct({
        slug: "equal-price",
        store: store._id,
        category: category._id,
        regularPrice: 5000,
        discountedPrice: 5000,
      });
      await createProduct({
        slug: "out-of-stock",
        store: store._id,
        category: category._id,
        regularPrice: 6000,
        discountedPrice: null,
        stock: 0,
        lowStockThreshold: 5,
      });

      const response = await listProducts("?sort=price_desc").expect(200);
      const products = response.body.data.products as Array<{ slug: string } & Record<string, unknown>>;
      const bySlug = Object.fromEntries(products.map((product) => [product.slug, product]));

      expect(bySlug["discounted"]).toMatchObject({
        regularPrice: 10000,
        discountedPrice: 7500,
        effectivePrice: 7500,
        discountPercent: 25,
        inStock: true,
        lowStock: false,
      });
      // Stock equal to the low-stock threshold counts as low stock; stock 0 is not "low", it is out of stock.
      expect(bySlug["no-discount"]).toMatchObject({
        regularPrice: 8000,
        discountedPrice: null,
        effectivePrice: 8000,
        discountPercent: 0,
        inStock: true,
        lowStock: true,
      });
      // A discounted price equal to the regular price is not a discount.
      expect(bySlug["equal-price"]).toMatchObject({
        regularPrice: 5000,
        discountedPrice: null,
        effectivePrice: 5000,
        discountPercent: 0,
      });
      expect(bySlug["out-of-stock"]).toMatchObject({
        effectivePrice: 6000,
        stock: 0,
        inStock: false,
        lowStock: false,
      });
    });

    it("filters by effective price (the discounted price when a discount is active)", async () => {
      const category = await createCategory({ slug: "pantry" });
      const store = await createStore({ slug: "store" });

      await createProduct({
        slug: "discounted-item",
        store: store._id,
        category: category._id,
        regularPrice: 10000,
        discountedPrice: 7000,
      });
      await createProduct({
        slug: "plain-8000",
        store: store._id,
        category: category._id,
        regularPrice: 8000,
        discountedPrice: null,
      });
      await createProduct({
        slug: "plain-5000",
        store: store._id,
        category: category._id,
        regularPrice: 5000,
        discountedPrice: null,
      });

      const within = await listProducts("?minPrice=7000&maxPrice=8000&sort=name_asc").expect(200);
      expect(slugsOf(within)).toEqual(["discounted-item", "plain-8000"]);

      const belowSevenThousand = await listProducts("?maxPrice=6999").expect(200);
      expect(slugsOf(belowSevenThousand)).toEqual(["plain-5000"]);

      const aboveSevenThousand = await listProducts("?minPrice=7001").expect(200);
      expect(slugsOf(aboveSevenThousand)).toEqual(["plain-8000"]);

      const exact = await listProducts("?minPrice=5000&maxPrice=5000").expect(200);
      expect(slugsOf(exact)).toEqual(["plain-5000"]);

      const openEnded = await listProducts("?minPrice=7500").expect(200);
      expect(slugsOf(openEnded)).toEqual(["plain-8000"]);
    });

    it("restricts results with inStock=true and discounted=true, and ignores flags set to false", async () => {
      const category = await createCategory({ slug: "pantry" });
      const store = await createStore({ slug: "store" });

      await createProduct({
        slug: "in-stock-discounted",
        store: store._id,
        category: category._id,
        regularPrice: 10000,
        discountedPrice: 8000,
        stock: 10,
      });
      await createProduct({
        slug: "in-stock-plain",
        store: store._id,
        category: category._id,
        regularPrice: 9000,
        stock: 10,
      });
      await createProduct({
        slug: "out-of-stock-discounted",
        store: store._id,
        category: category._id,
        regularPrice: 12000,
        discountedPrice: 9000,
        stock: 0,
      });
      await createProduct({
        slug: "out-of-stock-plain",
        store: store._id,
        category: category._id,
        regularPrice: 7000,
        stock: 0,
      });
      await createProduct({
        slug: "equal-price-not-discounted",
        store: store._id,
        category: category._id,
        regularPrice: 6000,
        discountedPrice: 6000,
        stock: 5,
      });

      const sorted = (params: string): request.Test =>
        listProducts(params ? `?${params}&sort=name_asc` : "?sort=name_asc");

      expect(slugsOf(await sorted("").expect(200))).toHaveLength(5);

      expect(slugsOf(await sorted("inStock=true").expect(200))).toEqual([
        "equal-price-not-discounted",
        "in-stock-discounted",
        "in-stock-plain",
      ]);
      expect(slugsOf(await sorted("inStock=false").expect(200))).toHaveLength(5);

      expect(slugsOf(await sorted("discounted=true").expect(200))).toEqual([
        "in-stock-discounted",
        "out-of-stock-discounted",
      ]);
      expect(slugsOf(await sorted("discounted=false").expect(200))).toHaveLength(5);

      const offers = await listProducts("?inStock=true&discounted=true").expect(200);
      expect(slugsOf(offers)).toEqual(["in-stock-discounted"]);
      expect(offers.body.meta).toMatchObject({ total: 1, totalPages: 1 });
    });

    it("filters by category and store slugs, alone and combined", async () => {
      const vegetables = await createCategory({ slug: "fresh-vegetables" });
      const fruits = await createCategory({ slug: "fresh-fruits" });
      const shonali = await createStore({ slug: "shonali-bazar" });
      const padma = await createStore({ slug: "padma-fresh-market" });

      await createProduct({
        slug: "veg-at-shonali",
        store: shonali._id,
        category: vegetables._id,
      });
      await createProduct({
        slug: "veg-at-padma",
        store: padma._id,
        category: vegetables._id,
      });
      await createProduct({
        slug: "fruit-at-shonali",
        store: shonali._id,
        category: fruits._id,
      });

      expect(slugsOf(await listProducts("?category=fresh-vegetables&sort=name_asc").expect(200))).toEqual([
        "veg-at-padma",
        "veg-at-shonali",
      ]);
      expect(slugsOf(await listProducts("?store=shonali-bazar&sort=name_asc").expect(200))).toEqual([
        "fruit-at-shonali",
        "veg-at-shonali",
      ]);
      expect(
        slugsOf(await listProducts("?category=fresh-vegetables&store=padma-fresh-market").expect(200)),
      ).toEqual(["veg-at-padma"]);

      // Slug filters are canonicalised to lowercase.
      expect(slugsOf(await listProducts("?category=Fresh-Vegetables&store=Padma-Fresh-Market").expect(200))).toEqual([
        "veg-at-padma",
      ]);

      // Unknown slugs produce an empty result set, not an error.
      const unknownCategory = await listProducts("?category=does-not-exist").expect(200);
      expect(unknownCategory.body.data.products).toEqual([]);
      expect(unknownCategory.body.meta).toEqual({ page: 1, limit: 12, total: 0, totalPages: 0 });

      const unknownStore = await listProducts("?store=does-not-exist").expect(200);
      expect(unknownStore.body.data.products).toEqual([]);
    });

    it("searches names and descriptions case-insensitively and ranks name matches above description matches", async () => {
      const category = await createCategory({ slug: "beverages" });
      const store = await createStore({ slug: "store" });
      const base = Date.UTC(2026, 0, 1, 0, 0, 0);
      const hour = 60 * 60 * 1000;

      await createProduct({
        slug: "fruit-drink",
        store: store._id,
        category: category._id,
        name: "Fruit Drink",
        description: "A sweet mango blend for hot afternoons.",
        stock: 10,
        createdAt: new Date(base + 4 * hour),
      });
      await createProduct({
        slug: "mango-lassi",
        store: store._id,
        category: category._id,
        name: "Mango Lassi",
        description: "Chilled yogurt drink.",
        stock: 10,
        createdAt: new Date(base + 1 * hour),
      });
      await createProduct({
        slug: "organic-mango",
        store: store._id,
        category: category._id,
        name: "Organic Mango",
        description: "Naturally grown seasonal fruit.",
        stock: 10,
        createdAt: new Date(base + 3 * hour),
      });
      await createProduct({
        slug: "mango-juice",
        store: store._id,
        category: category._id,
        name: "Mango Juice",
        description: "Pressed from ripe mangoes.",
        stock: 10,
        createdAt: new Date(base + 2 * hour),
      });
      await createProduct({
        slug: "apple-juice",
        store: store._id,
        category: category._id,
        name: "Apple Juice",
        description: "Crisp and refreshing.",
        stock: 10,
      });

      // Prefix (4) > substring (3) > description-only (1); ties break by newest first.
      const search = await listProducts("?q=mango").expect(200);
      expect(slugsOf(search)).toEqual(["mango-juice", "mango-lassi", "organic-mango", "fruit-drink"]);
      expect(search.body.meta).toEqual({ page: 1, limit: 12, total: 4, totalPages: 1 });

      const upperCase = await listProducts("?q=MANGO").expect(200);
      expect(slugsOf(upperCase)).toEqual(["mango-juice", "mango-lassi", "organic-mango", "fruit-drink"]);

      const descriptionOnly = await listProducts("?q=blend").expect(200);
      expect(slugsOf(descriptionOnly)).toEqual(["fruit-drink"]);

      // An explicit sort overrides relevance ranking but keeps the search filter.
      const cheapestFirst = await listProducts("?q=mango&sort=name_asc").expect(200);
      expect(slugsOf(cheapestFirst)).toEqual(["fruit-drink", "mango-juice", "mango-lassi", "organic-mango"]);

      const filteredSearch = await listProducts("?q=mango&sort=price_asc&limit=2&page=1").expect(200);
      expect(filteredSearch.body.meta).toEqual({ page: 1, limit: 2, total: 4, totalPages: 2 });
    });

    it("treats search input literally (regular-expression characters are escaped)", async () => {
      const category = await createCategory({ slug: "snacks" });
      const store = await createStore({ slug: "store" });

      await createProduct({
        slug: "ginger-fresh-parens",
        store: store._id,
        category: category._id,
        name: "Ginger (Fresh)",
        description: "Whole ginger roots.",
      });
      await createProduct({
        slug: "ginger-fresh-plain",
        store: store._id,
        category: category._id,
        name: "Ginger Fresh",
        description: "Whole ginger roots.",
      });
      await createProduct({
        slug: "axb-snack",
        store: store._id,
        category: category._id,
        name: "AXB Snack",
        description: "Crunchy trail snack.",
      });
      await createProduct({
        slug: "trail-mix",
        store: store._id,
        category: category._id,
        name: "Trail Mix A.B",
        description: "Nuts and raisins.",
      });

      // Parentheses are matched literally, not as a regex group.
      const parens = await listProducts(`?q=${encodeURIComponent("(fresh)")}`).expect(200);
      expect(slugsOf(parens)).toEqual(["ginger-fresh-parens"]);

      // "a.b" must not act as a wildcard for "AXB".
      const dot = await listProducts("?q=a.b").expect(200);
      expect(slugsOf(dot)).toEqual(["trail-mix"]);

      // "+" is literal: no product name contains "gin+ger".
      const plus = await listProducts(`?q=${encodeURIComponent("gin+ger")}`).expect(200);
      expect(slugsOf(plus)).toEqual([]);

      // Unbalanced brackets and wildcard patterns never crash or match everything.
      const bracket = await listProducts(`?q=${encodeURIComponent("[")}`).expect(200);
      expect(slugsOf(bracket)).toEqual([]);
      const wildcard = await listProducts(`?q=${encodeURIComponent(".*")}`).expect(200);
      expect(slugsOf(wildcard)).toEqual([]);
    });

    it("ignores blank search values and applies no search filter", async () => {
      const category = await createCategory({ slug: "pantry" });
      const store = await createStore({ slug: "store" });
      await createProduct({ slug: "rice", store: store._id, category: category._id, name: "Rice" });
      await createProduct({ slug: "dal", store: store._id, category: category._id, name: "Dal" });

      const empty = await listProducts("?q=").expect(200);
      expect(empty.body.meta).toMatchObject({ total: 2 });
      expect(slugsOf(empty).sort()).toEqual(["dal", "rice"]);

      const whitespace = await listProducts("?q=%20%20%20").expect(200);
      expect(whitespace.body.meta).toMatchObject({ total: 2 });
      expect(slugsOf(whitespace).sort()).toEqual(["dal", "rice"]);
    });

    it("sorts by featured (default), newest, price, discount and name", async () => {
      const category = await createCategory({ slug: "pantry" });
      const store = await createStore({ slug: "store" });
      const base = Date.UTC(2026, 0, 1, 0, 0, 0);
      const hour = 60 * 60 * 1000;

      // Featured score = inStock 40 + discount 30 + hasImages 15 + min(stock, 15).
      await createProduct({
        slug: "zesty-lemon",
        store: store._id,
        category: category._id,
        name: "Zesty Lemon",
        regularPrice: 5000,
        discountedPrice: null,
        stock: 10,
        images: [SAMPLE_IMAGE],
        createdAt: new Date(base + 1 * hour),
        // 40 + 0 + 15 + 10 = 65
      });
      await createProduct({
        slug: "alphonso-mango",
        store: store._id,
        category: category._id,
        name: "Alphonso Mango",
        regularPrice: 10000,
        discountedPrice: 6000,
        stock: 20,
        images: [SAMPLE_IMAGE],
        createdAt: new Date(base + 2 * hour),
        // 40 + 30 + 15 + 15 = 100
      });
      await createProduct({
        slug: "mint-leaves",
        store: store._id,
        category: category._id,
        name: "Mint Leaves",
        regularPrice: 8000,
        discountedPrice: null,
        stock: 5,
        images: [],
        createdAt: new Date(base + 3 * hour),
        // 40 + 0 + 0 + 5 = 45
      });
      await createProduct({
        slug: "basmati-rice",
        store: store._id,
        category: category._id,
        name: "Basmati Rice",
        regularPrice: 20000,
        discountedPrice: 15000,
        stock: 0,
        images: [SAMPLE_IMAGE],
        createdAt: new Date(base + 4 * hour),
        // 0 + 30 + 15 + 0 = 45
      });

      const featured = await listProducts().expect(200);
      expect(slugsOf(featured)).toEqual([
        "alphonso-mango",
        "zesty-lemon",
        "basmati-rice",
        "mint-leaves",
      ]);

      // relevance without a search term is the same merchandising order as featured.
      const relevance = await listProducts("?sort=relevance").expect(200);
      expect(slugsOf(relevance)).toEqual(slugsOf(featured));

      const explicitFeatured = await listProducts("?sort=featured").expect(200);
      expect(slugsOf(explicitFeatured)).toEqual(slugsOf(featured));

      const newest = await listProducts("?sort=newest").expect(200);
      expect(slugsOf(newest)).toEqual([
        "basmati-rice",
        "mint-leaves",
        "alphonso-mango",
        "zesty-lemon",
      ]);

      // Price sorting uses the effective (discounted) price.
      const priceAsc = await listProducts("?sort=price_asc").expect(200);
      expect(slugsOf(priceAsc)).toEqual([
        "zesty-lemon",
        "alphonso-mango",
        "mint-leaves",
        "basmati-rice",
      ]);

      const priceDesc = await listProducts("?sort=price_desc").expect(200);
      expect(slugsOf(priceDesc)).toEqual([
        "basmati-rice",
        "mint-leaves",
        "alphonso-mango",
        "zesty-lemon",
      ]);

      // Deepest discount first; 0% discounts tie-break by featured score (lemon 65 before mint 45).
      const discount = await listProducts("?sort=discount").expect(200);
      expect(slugsOf(discount)).toEqual([
        "alphonso-mango",
        "basmati-rice",
        "zesty-lemon",
        "mint-leaves",
      ]);

      const nameAsc = await listProducts("?sort=name_asc").expect(200);
      expect(slugsOf(nameAsc)).toEqual([
        "alphonso-mango",
        "basmati-rice",
        "mint-leaves",
        "zesty-lemon",
      ]);
    });

    it("paginates results with accurate meta and never repeats items across pages", async () => {
      const category = await createCategory({ slug: "pantry" });
      const store = await createStore({ slug: "store" });
      for (let index = 0; index < 5; index += 1) {
        await createProduct({
          slug: `item-${index + 1}`,
          store: store._id,
          category: category._id,
          name: `Item ${index + 1}`,
          stock: 10,
        });
      }

      const first = await listProducts("?sort=name_asc&limit=2&page=1").expect(200);
      expect(first.body.meta).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });
      expect(slugsOf(first)).toEqual(["item-1", "item-2"]);

      const second = await listProducts("?sort=name_asc&limit=2&page=2").expect(200);
      expect(second.body.meta).toEqual({ page: 2, limit: 2, total: 5, totalPages: 3 });
      expect(slugsOf(second)).toEqual(["item-3", "item-4"]);

      const third = await listProducts("?sort=name_asc&limit=2&page=3").expect(200);
      expect(third.body.meta).toEqual({ page: 3, limit: 2, total: 5, totalPages: 3 });
      expect(slugsOf(third)).toEqual(["item-5"]);

      const pastTheEnd = await listProducts("?sort=name_asc&limit=2&page=4").expect(200);
      expect(pastTheEnd.body.data.products).toEqual([]);
      expect(pastTheEnd.body.meta).toEqual({ page: 4, limit: 2, total: 5, totalPages: 3 });

      const defaults = await listProducts().expect(200);
      expect(defaults.body.meta).toEqual({ page: 1, limit: 12, total: 5, totalPages: 1 });

      const maxLimit = await listProducts("?limit=48").expect(200);
      expect(maxLimit.body.meta).toEqual({ page: 1, limit: 48, total: 5, totalPages: 1 });
    });

    const invalidQueries: Array<[string, string, string]> = [
      ["an unknown sort option", "sort=popular", "sort"],
      ["a category that is not a slug", `category=${encodeURIComponent("fresh vegetables")}`, "category"],
      ["a store that is not a slug", "store=shonali_bazar", "store"],
      ["a non-numeric minimum price", "minPrice=cheap", "minPrice"],
      ["a fractional minimum price", "minPrice=10.5", "minPrice"],
      ["a negative maximum price", "maxPrice=-1", "maxPrice"],
      ["a price above the allowed maximum", "minPrice=100000001", "minPrice"],
      ["an out-of-range stock flag", "inStock=yes", "inStock"],
      ["an out-of-range discounted flag", "discounted=1", "discounted"],
      ["a zero page", "page=0", "page"],
      ["a fractional page", "page=1.5", "page"],
      ["a non-numeric page", "page=first", "page"],
      ["a zero limit", "limit=0", "limit"],
      ["a limit above 48", "limit=49", "limit"],
      ["a non-numeric limit", "limit=all", "limit"],
      ["a search term longer than 100 characters", `q=${"a".repeat(101)}`, "q"],
    ];

    it.each(invalidQueries)("rejects %s with 422 VALIDATION_ERROR", async (_label, query, path) => {
      const response = await request(app).get(`/api/products?${query}`).expect(422);

      expect(response.body.success).toBe(false);
      expect(response.body.error).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "The request contains invalid data.",
      });
      expect(response.body.error.details.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path })]),
      );
    });

    it("rejects a minimum price above the maximum with a clear message", async () => {
      const response = await listProducts("?minPrice=9000&maxPrice=8000").expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.details.issues).toEqual([
        expect.objectContaining({
          path: "maxPrice",
          message: "maxPrice must be greater than or equal to minPrice.",
        }),
      ]);
    });

    it("reports every invalid field in one response", async () => {
      const response = await listProducts("?sort=wrong&page=0&limit=100&inStock=maybe").expect(422);

      const paths = (response.body.error.details.issues as { path: string }[]).map((issue) => issue.path);
      expect(paths.sort()).toEqual(["inStock", "limit", "page", "sort"]);
    });
  });

  describe("GET /api/products/:slug", () => {
    async function seedDetailFixture() {
      const category = await createCategory({
        slug: "fresh-vegetables",
        name: "Fresh Vegetables",
        description: "Farm-fresh vegetables picked for today's kitchen.",
      });
      const otherCategory = await createCategory({
        slug: "fresh-fruits",
        name: "Fresh Fruits",
        description: "Seasonal local fruits.",
      });
      const inactiveCategory = await createCategory({ slug: "hidden-category", isActive: false });
      const store = await createStore({
        slug: "shonali-bazar",
        name: "Shonali Bazar",
        description: "A family-run neighbourhood bazar in Dhanmondi.",
        logoUrl: null,
        coverUrl: "https://images.unsplash.com/photo-1578916171728-46686eac8d58?w=1400&q=75",
        address: "House 27, Road 8, Dhanmondi, Dhaka 1209",
        phone: "+880 1711-000101",
        openingHours: "Daily · 8:00 AM – 10:00 PM",
      });
      const hiddenStore = await createStore({ slug: "hidden-store", isActive: false });
      const base = Date.UTC(2026, 0, 1, 0, 0, 0);
      const hour = 60 * 60 * 1000;

      const tomatoes = await createProduct({
        slug: "fresh-tomatoes",
        store: store._id,
        category: category._id,
        name: "Fresh Tomatoes",
        description: "Firm, ripe deshi tomatoes with a bright tang.",
        images: [SAMPLE_IMAGE, `${SAMPLE_IMAGE}&variant=2`],
        unit: "1 kg",
        regularPrice: 6000,
        discountedPrice: 5200,
        stock: 50,
        lowStockThreshold: 10,
        createdAt: new Date(base + 1 * hour),
      });

      // Same-category candidates with controlled featured scores:
      // inStock 40 + discount 30 + images 15 + min(stock, 15)
      await createProduct({
        slug: "related-third",
        store: store._id,
        category: category._id,
        name: "Related Third",
        stock: 2,
        discountedPrice: 8000,
        regularPrice: 10000,
        images: [SAMPLE_IMAGE],
        createdAt: new Date(base + 2 * hour),
        // 40 + 30 + 15 + 2 = 87
      });
      await createProduct({
        slug: "related-first",
        store: store._id,
        category: category._id,
        name: "Related First",
        stock: 25,
        discountedPrice: null,
        regularPrice: 10000,
        images: [SAMPLE_IMAGE],
        createdAt: new Date(base + 3 * hour),
        // 40 + 0 + 15 + 15 = 70
      });
      await createProduct({
        slug: "related-second",
        store: store._id,
        category: category._id,
        name: "Related Second",
        stock: 3,
        discountedPrice: null,
        regularPrice: 10000,
        images: [SAMPLE_IMAGE],
        createdAt: new Date(base + 4 * hour),
        // 40 + 0 + 15 + 3 = 58
      });
      await createProduct({
        slug: "related-fourth",
        store: store._id,
        category: category._id,
        name: "Related Fourth",
        stock: 8,
        discountedPrice: null,
        regularPrice: 10000,
        images: [],
        createdAt: new Date(base + 5 * hour),
        // 40 + 0 + 0 + 8 = 48
      });
      await createProduct({
        slug: "related-fifth-cut-off",
        store: store._id,
        category: category._id,
        name: "Related Fifth Cut Off",
        stock: 0,
        discountedPrice: 8000,
        regularPrice: 10000,
        images: [SAMPLE_IMAGE],
        createdAt: new Date(base + 6 * hour),
        // 0 + 30 + 15 + 0 = 45
      });

      // Never related: different category, inactive product, product of an inactive store/category.
      await createProduct({
        slug: "fruit-in-other-category",
        store: store._id,
        category: otherCategory._id,
        name: "Fruit In Other Category",
        stock: 99,
        discountedPrice: 5000,
        regularPrice: 10000,
      });
      await createProduct({
        slug: "inactive-in-same-category",
        store: store._id,
        category: category._id,
        name: "Inactive In Same Category",
        stock: 99,
        isActive: false,
      });
      await createProduct({
        slug: "inactive-store-same-category",
        store: hiddenStore._id,
        category: category._id,
        name: "Inactive Store Same Category",
        stock: 99,
      });
      await createProduct({
        slug: "inactive-category-product",
        store: store._id,
        category: inactiveCategory._id,
        name: "Inactive Category Product",
        stock: 99,
      });

      return { category, store, tomatoes };
    }

    it("returns the full product detail, store contact fields and up to four featured related items", async () => {
      const { category, store } = await seedDetailFixture();

      const response = await request(app).get("/api/products/fresh-tomatoes").expect(200);

      expect(response.body.success).toBe(true);
      expect(Object.keys(response.body.data).sort()).toEqual(["product", "related"]);

      const { product, related } = response.body.data;
      expect(product).toEqual({
        id: expect.any(String),
        name: "Fresh Tomatoes",
        slug: "fresh-tomatoes",
        description: "Firm, ripe deshi tomatoes with a bright tang.",
        images: [SAMPLE_IMAGE, `${SAMPLE_IMAGE}&variant=2`],
        unit: "1 kg",
        regularPrice: 6000,
        discountedPrice: 5200,
        effectivePrice: 5200,
        discountPercent: 13,
        stock: 50,
        inStock: true,
        lowStock: false,
        category: {
          id: category._id.toString(),
          name: "Fresh Vegetables",
          slug: "fresh-vegetables",
          description: "Farm-fresh vegetables picked for today's kitchen.",
        },
        store: {
          id: store._id.toString(),
          name: "Shonali Bazar",
          slug: "shonali-bazar",
          description: "A family-run neighbourhood bazar in Dhanmondi.",
          logoUrl: null,
          coverUrl: "https://images.unsplash.com/photo-1578916171728-46686eac8d58?w=1400&q=75",
          address: "House 27, Road 8, Dhanmondi, Dhaka 1209",
          phone: "+880 1711-000101",
          openingHours: "Daily · 8:00 AM – 10:00 PM",
        },
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });

      // Related items are active, from the same category, exclude the product itself and are capped at four.
      expect(related.map((item: { slug: string }) => item.slug)).toEqual([
        "related-third",
        "related-first",
        "related-second",
        "related-fourth",
      ]);
      // Related items use the compact summary shape (no store contact details or category description).
      expect(Object.keys(related[0]).sort()).toEqual(
        [
          "category",
          "createdAt",
          "description",
          "discountPercent",
          "discountedPrice",
          "effectivePrice",
          "id",
          "images",
          "inStock",
          "lowStock",
          "name",
          "regularPrice",
          "slug",
          "stock",
          "store",
          "unit",
          "updatedAt",
        ].sort(),
      );
      expect(Object.keys(related[0].store).sort()).toEqual(["id", "name", "slug"]);
      expect(Object.keys(related[0].category).sort()).toEqual(["id", "name", "slug"]);
      expect(related[0]).toMatchObject({
        name: "Related Third",
        effectivePrice: 8000,
        discountPercent: 20,
        category: { slug: "fresh-vegetables" },
        store: { slug: "shonali-bazar" },
      });
      for (const item of related) {
        expect(item.slug).not.toBe("fresh-tomatoes");
      }
    });

    it("matches slugs case-insensitively", async () => {
      await seedDetailFixture();

      const response = await request(app).get("/api/products/Fresh-Tomatoes").expect(200);
      expect(response.body.data.product.slug).toBe("fresh-tomatoes");
    });

    it("returns an empty related list when no other products share the category", async () => {
      const category = await createCategory({ slug: "solo-category" });
      const store = await createStore({ slug: "solo-store" });
      await createProduct({
        slug: "solo-product",
        store: store._id,
        category: category._id,
      });

      const response = await request(app).get("/api/products/solo-product").expect(200);
      expect(response.body.data.related).toEqual([]);
      expect(response.body.data.product.related).toBeUndefined();
    });

    it("returns 404 PRODUCT_NOT_FOUND for unknown slugs", async () => {
      const response = await request(app).get("/api/products/not-a-real-product").expect(404);

      expect(response.body).toEqual({
        success: false,
        error: { code: "PRODUCT_NOT_FOUND", message: "Product not found." },
      });
    });

    it("treats inactive products, inactive stores and inactive categories as not found", async () => {
      await seedDetailFixture();

      for (const slug of [
        "inactive-in-same-category",
        "inactive-store-same-category",
        "inactive-category-product",
      ]) {
        const response = await request(app).get(`/api/products/${slug}`).expect(404);
        expect(response.body).toEqual({
          success: false,
          error: { code: "PRODUCT_NOT_FOUND", message: "Product not found." },
        });
      }
    });

    it("rejects slugs with invalid characters with 422 VALIDATION_ERROR", async () => {
      const response = await request(app).get("/api/products/not_a_slug").expect(422);

      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.details.issues).toEqual([
        expect.objectContaining({ path: "slug" }),
      ]);
    });

    it("keeps the 404 JSON envelope for deeper unknown routes", async () => {
      const response = await request(app).get("/api/products/fresh-tomatoes/extra").expect(404);
      expect(response.body.error.code).toBe("ROUTE_NOT_FOUND");
    });
  });
});
