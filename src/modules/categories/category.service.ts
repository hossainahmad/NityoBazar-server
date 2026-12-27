import type { PipelineStage } from "mongoose";

import { CategoryModel } from "./category.model.js";

export interface CategorySummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  /** Lucide icon name rendered by the client (e.g. "carrot"). */
  icon: string | null;
  sortOrder: number;
  /** Active products in active stores that belong to this category. */
  productCount: number;
}

/**
 * Lists active categories in merchandising order. Product counts are computed
 * in the database and only include products that are publicly visible
 * (active product + active store).
 */
export async function listCategories(): Promise<CategorySummary[]> {
  const pipeline: PipelineStage[] = [
    { $match: { isActive: true } },
    { $sort: { sortOrder: 1, name: 1, _id: 1 } },
    {
      $lookup: {
        from: "products",
        let: { categoryId: "$_id" },
        pipeline: [
          { $match: { $expr: { $eq: ["$category", "$$categoryId"] }, isActive: true } },
          {
            $lookup: {
              from: "stores",
              localField: "store",
              foreignField: "_id",
              pipeline: [{ $project: { _id: 1, isActive: 1 } }],
              as: "storeDoc",
            },
          },
          { $match: { "storeDoc.isActive": true } },
          { $count: "count" },
        ],
        as: "productStats",
      },
    },
    {
      $project: {
        _id: 0,
        id: { $toString: "$_id" },
        name: 1,
        slug: 1,
        description: { $ifNull: ["$description", null] },
        imageUrl: { $ifNull: ["$imageUrl", null] },
        icon: { $ifNull: ["$icon", null] },
        sortOrder: 1,
        productCount: { $ifNull: [{ $arrayElemAt: ["$productStats.count", 0] }, 0] },
      },
    },
  ];

  return CategoryModel.aggregate<CategorySummary>(pipeline);
}
