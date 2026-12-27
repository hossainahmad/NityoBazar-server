import type { PipelineStage } from "mongoose";

import { AppError } from "../../lib/app-error.js";
import { StoreModel } from "./store.model.js";
import type { StoreSort } from "./store.validation.js";

export interface StoreSummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  address: string;
  phone: string;
  openingHours: string | null;
  /** Active products belonging to the store. */
  productCount: number;
  /** Active products currently in stock. */
  inStockCount: number;
  /** Distinct active categories represented in the store's active products. */
  categoryCount: number;
}

export interface StoreListOptions {
  sort?: StoreSort;
  limit?: number;
}

/**
 * Joins per-store product statistics computed from active products (and only
 * active categories for the category count). Inactive stores never appear.
 */
function buildStorePipeline(match: PipelineStage.Match["$match"], options: StoreListOptions = {}): PipelineStage[] {
  const sort = options.sort ?? "popular";
  const limit = options.limit ?? 12;

  return [
    { $match: match },
    {
      $lookup: {
        from: "products",
        let: { storeId: "$_id" },
        pipeline: [
          { $match: { $expr: { $eq: ["$store", "$$storeId"] }, isActive: true } },
          {
            $lookup: {
              from: "categories",
              localField: "category",
              foreignField: "_id",
              pipeline: [{ $project: { _id: 1, isActive: 1 } }],
              as: "categoryDoc",
            },
          },
          { $match: { "categoryDoc.isActive": true } },
          {
            $group: {
              _id: null,
              productCount: { $sum: 1 },
              inStockCount: { $sum: { $cond: [{ $gt: ["$stock", 0] }, 1, 0] } },
              categories: { $addToSet: "$category" },
            },
          },
          {
            $project: {
              _id: 0,
              productCount: 1,
              inStockCount: 1,
              categoryCount: { $size: "$categories" },
            },
          },
        ],
        as: "stats",
      },
    },
    {
      $project: {
        _id: 0,
        id: { $toString: "$_id" },
        name: 1,
        slug: 1,
        description: { $ifNull: ["$description", null] },
        logoUrl: { $ifNull: ["$logoUrl", null] },
        coverUrl: { $ifNull: ["$coverUrl", null] },
        address: 1,
        phone: 1,
        openingHours: { $ifNull: ["$openingHours", null] },
        productCount: { $ifNull: [{ $arrayElemAt: ["$stats.productCount", 0] }, 0] },
        inStockCount: { $ifNull: [{ $arrayElemAt: ["$stats.inStockCount", 0] }, 0] },
        categoryCount: { $ifNull: [{ $arrayElemAt: ["$stats.categoryCount", 0] }, 0] },
      },
    },
    { $sort: sort === "name" ? { name: 1, slug: 1 } : { productCount: -1, name: 1, slug: 1 } },
    { $limit: limit },
  ];
}

/** Public store directory, ordered by product count (popular) or name. */
export async function listStores(options: StoreListOptions = {}): Promise<StoreSummary[]> {
  return StoreModel.aggregate<StoreSummary>(buildStorePipeline({ isActive: true }, options));
}

/** Public store profile by slug. Inactive or missing stores return 404. */
export async function getStoreBySlug(slug: string): Promise<StoreSummary> {
  const normalizedSlug = slug.trim().toLowerCase();
  const [store] = await StoreModel.aggregate<StoreSummary>(
    buildStorePipeline({ isActive: true, slug: normalizedSlug }, { limit: 1 }),
  );

  if (!store) {
    throw new AppError(404, "STORE_NOT_FOUND", "Store not found.");
  }

  return store;
}
