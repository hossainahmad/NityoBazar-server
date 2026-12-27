import { Types } from "mongoose";

import { CategoryModel } from "../modules/categories/category.model.js";
import { ProductModel } from "../modules/products/product.model.js";
import { StoreModel } from "../modules/stores/store.model.js";
import { SEED_CATEGORIES, SEED_PRODUCTS, SEED_STORES } from "./catalogue-data.js";

/**
 * Deterministic creation time for seeded products: 5 January 2026, 06:00 UTC,
 * one hour apart in catalogue order. Keeping timestamps fixed makes "newest"
 * sorting stable across machines and re-seeds.
 */
export const CATALOGUE_EPOCH_MS = Date.UTC(2026, 0, 5, 6, 0, 0);
export const PRODUCT_SPACING_MS = 60 * 60 * 1000;

export interface SeedCounts {
  created: number;
  updated: number;
  unchanged: number;
  total: number;
}

export interface SeedCatalogueResult {
  categories: SeedCounts;
  stores: SeedCounts;
  products: SeedCounts;
}

type SeedFields = Record<string, unknown>;
type SeedRecord = Record<string, unknown>;

type WritePlan =
  | { action: "create" }
  | { action: "update" }
  | { action: "unchanged" };

function comparable(value: unknown): unknown {
  return value === undefined ? null : value;
}

/** Compares seed values with stored documents: ObjectIds by string, arrays element-wise, undefined/null equal. */
function sameValue(stored: unknown, expected: unknown): boolean {
  if (stored instanceof Types.ObjectId || expected instanceof Types.ObjectId) {
    return String(stored) === String(expected);
  }
  if (Array.isArray(stored) || Array.isArray(expected)) {
    return (
      Array.isArray(stored) &&
      Array.isArray(expected) &&
      stored.length === expected.length &&
      stored.every((item, index) => sameValue(item, expected[index]))
    );
  }
  return comparable(stored) === comparable(expected);
}

function planSeedWrite(existing: SeedRecord | null, fields: SeedFields): WritePlan {
  if (!existing) return { action: "create" };

  const changed = Object.keys(fields).filter((key) => !sameValue(existing[key], fields[key]));
  return changed.length > 0 ? { action: "update" } : { action: "unchanged" };
}

function summarize(outcomes: Array<WritePlan["action"]>): SeedCounts {
  const counts: SeedCounts = { created: 0, updated: 0, unchanged: 0, total: outcomes.length };
  for (const action of outcomes) {
    if (action === "create") counts.created += 1;
    else if (action === "update") counts.updated += 1;
    else counts.unchanged += 1;
  }
  return counts;
}

const CREATE_OPTIONS = { upsert: true, timestamps: false, setDefaultsOnInsert: false } as const;
const UPDATE_OPTIONS = { timestamps: false } as const;

/**
 * Idempotently seeds the demo catalogue (categories → stores → products).
 *
 * Documents are matched by slug. Missing documents are inserted (with stable
 * timestamps for products); drifted documents are restored to the seed values
 * while keeping their original `_id` and `createdAt`; identical documents are
 * left untouched. Re-running the seed therefore creates and updates nothing.
 */
export async function seedCatalogue(now: Date = new Date()): Promise<SeedCatalogueResult> {
  const categoryIds = new Map<string, Types.ObjectId>();
  const storeIds = new Map<string, Types.ObjectId>();

  const categoryOutcomes: Array<WritePlan["action"]> = [];
  for (const seed of SEED_CATEGORIES) {
    const fields: SeedFields = {
      name: seed.name,
      slug: seed.slug,
      description: seed.description,
      imageUrl: seed.imageUrl,
      icon: seed.icon,
      isActive: true,
      sortOrder: seed.sortOrder,
    };
    const existing = (await CategoryModel.findOne({ slug: seed.slug }).lean()) as SeedRecord | null;
    const plan = planSeedWrite(existing, fields);

    if (plan.action === "create") {
      await CategoryModel.updateOne(
        { slug: seed.slug },
        { $set: fields, $setOnInsert: { createdAt: now, updatedAt: now } },
        CREATE_OPTIONS,
      );
    } else if (plan.action === "update") {
      await CategoryModel.updateOne(
        { slug: seed.slug },
        { $set: { ...fields, updatedAt: now } },
        UPDATE_OPTIONS,
      );
    }

    const stored = (await CategoryModel.findOne({ slug: seed.slug }, { _id: 1 })
      .lean()
      .orFail()) as { _id: Types.ObjectId };
    categoryIds.set(seed.slug, stored._id);
    categoryOutcomes.push(plan.action);
  }

  const storeOutcomes: Array<WritePlan["action"]> = [];
  for (const seed of SEED_STORES) {
    const fields: SeedFields = {
      name: seed.name,
      slug: seed.slug,
      description: seed.description,
      logoUrl: seed.logoUrl,
      coverUrl: seed.coverUrl,
      address: seed.address,
      phone: seed.phone,
      openingHours: seed.openingHours,
      isActive: true,
    };
    const existing = (await StoreModel.findOne({ slug: seed.slug }).lean()) as SeedRecord | null;
    const plan = planSeedWrite(existing, fields);

    if (plan.action === "create") {
      await StoreModel.updateOne(
        { slug: seed.slug },
        { $set: fields, $setOnInsert: { createdAt: now, updatedAt: now } },
        CREATE_OPTIONS,
      );
    } else if (plan.action === "update") {
      await StoreModel.updateOne(
        { slug: seed.slug },
        { $set: { ...fields, updatedAt: now } },
        UPDATE_OPTIONS,
      );
    }

    const stored = (await StoreModel.findOne({ slug: seed.slug }, { _id: 1 })
      .lean()
      .orFail()) as { _id: Types.ObjectId };
    storeIds.set(seed.slug, stored._id);
    storeOutcomes.push(plan.action);
  }

  const productOutcomes: Array<WritePlan["action"]> = [];
  for (const [index, seed] of SEED_PRODUCTS.entries()) {
    const storeId = storeIds.get(seed.store);
    const categoryId = categoryIds.get(seed.category);
    if (!storeId || !categoryId) {
      throw new Error(
        `Demo product "${seed.slug}" references unknown ${storeId ? "category" : "store"} "${storeId ? seed.category : seed.store}".`,
      );
    }

    const fields: SeedFields = {
      store: storeId,
      category: categoryId,
      name: seed.name,
      slug: seed.slug,
      description: seed.description,
      images: [...seed.images],
      unit: seed.unit,
      regularPrice: seed.regularPrice,
      discountedPrice: seed.discountedPrice,
      stock: seed.stock,
      lowStockThreshold: seed.lowStockThreshold,
      isActive: true,
      createdBy: null,
    };
    const existing = (await ProductModel.findOne({ slug: seed.slug }).lean()) as SeedRecord | null;
    const plan = planSeedWrite(existing, fields);

    if (plan.action === "create") {
      const createdAt = new Date(CATALOGUE_EPOCH_MS + index * PRODUCT_SPACING_MS);
      await ProductModel.updateOne(
        { slug: seed.slug },
        { $set: fields, $setOnInsert: { createdAt, updatedAt: createdAt } },
        CREATE_OPTIONS,
      );
    } else if (plan.action === "update") {
      await ProductModel.updateOne(
        { slug: seed.slug },
        { $set: { ...fields, updatedAt: now } },
        UPDATE_OPTIONS,
      );
    }

    productOutcomes.push(plan.action);
  }

  return {
    categories: summarize(categoryOutcomes),
    stores: summarize(storeOutcomes),
    products: summarize(productOutcomes),
  };
}
