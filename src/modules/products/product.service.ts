import type { PipelineStage } from "mongoose";

import { AppError } from "../../lib/app-error.js";
import type { PaginationMeta } from "../../lib/api-response.js";
import { escapeRegExp } from "../../lib/escape-regexp.js";
import { ProductModel } from "./product.model.js";
import type { ListProductsQuery, ProductSort } from "./product.validation.js";

export interface ProductStoreSummary {
  id: string;
  name: string;
  slug: string;
}

export interface ProductCategorySummary {
  id: string;
  name: string;
  slug: string;
}

/** Public product shape returned by list endpoints and embedded in related lists. */
export interface ProductSummary {
  id: string;
  name: string;
  slug: string;
  description: string;
  images: string[];
  unit: string;
  regularPrice: number;
  discountedPrice: number | null;
  effectivePrice: number;
  discountPercent: number;
  stock: number;
  inStock: boolean;
  lowStock: boolean;
  category: ProductCategorySummary;
  store: ProductStoreSummary;
  createdAt: Date;
  updatedAt: Date;
}

/** Detail shape adds full store information and the category description. */
export interface ProductDetail extends Omit<ProductSummary, "store" | "category"> {
  category: ProductCategorySummary & { description: string | null };
  store: ProductStoreSummary & {
    description: string | null;
    logoUrl: string | null;
    coverUrl: string | null;
    address: string;
    phone: string;
    openingHours: string | null;
  };
}

export interface ProductListResult {
  products: ProductSummary[];
  meta: PaginationMeta;
}

export interface ProductDetailResult {
  product: ProductDetail;
  related: ProductSummary[];
}

export type ProductListOptions = Omit<ListProductsQuery, "sort" | "page" | "limit"> & {
  sort?: ProductSort;
  page?: number;
  limit?: number;
};

/**
 * A discount is only active when `discountedPrice` is a real number that is
 * lower than `regularPrice`. Equal prices are treated as "no discount".
 */
const DISCOUNT_CONDITION = {
  $and: [
    // $isNumber (unlike $type) matches every numeric BSON type: double, int, long, decimal.
    { $isNumber: "$discountedPrice" },
    { $gt: ["$regularPrice", 0] },
    { $lt: ["$discountedPrice", "$regularPrice"] },
  ],
};

interface ProductListFacetRow {
  items: ProductSummary[];
  totalCount: Array<{ count: number }>;
}

function computedFieldsStages(): PipelineStage[] {
  return [
    {
      $addFields: {
        effectivePrice: { $cond: [DISCOUNT_CONDITION, "$discountedPrice", "$regularPrice"] },
        discountPercent: {
          $cond: [
            DISCOUNT_CONDITION,
            {
              $round: [
                {
                  $multiply: [
                    {
                      $divide: [
                        { $subtract: ["$regularPrice", "$discountedPrice"] },
                        "$regularPrice",
                      ],
                    },
                    100,
                  ],
                },
                0,
              ],
            },
            0,
          ],
        },
        inStock: { $gt: ["$stock", 0] },
        lowStock: {
          $and: [{ $gt: ["$stock", 0] }, { $lte: ["$stock", "$lowStockThreshold"] }],
        },
        // Deterministic "merchandising" score: in-stock, discounted and imaged
        // products first, with deeper stock acting as a small tie-breaker.
        featuredScore: {
          $add: [
            { $cond: [{ $gt: ["$stock", 0] }, 40, 0] },
            { $cond: [DISCOUNT_CONDITION, 30, 0] },
            { $cond: [{ $gt: [{ $size: { $ifNull: ["$images", []] } }, 0] }, 15, 0] },
            { $min: ["$stock", 15] },
          ],
        },
      },
    },
  ];
}

function sortStageFor(sort: ProductSort, hasSearch: boolean): Record<string, 1 | -1> {
  switch (sort) {
    case "newest":
      return { createdAt: -1, _id: 1 };
    case "price_asc":
      return { effectivePrice: 1, createdAt: -1, _id: 1 };
    case "price_desc":
      return { effectivePrice: -1, createdAt: -1, _id: 1 };
    case "discount":
      return { discountPercent: -1, featuredScore: -1, createdAt: -1, _id: 1 };
    case "name_asc":
      return { name: 1, _id: 1 };
    case "featured":
      return { featuredScore: -1, createdAt: -1, _id: 1 };
    case "relevance":
    default:
      return hasSearch
        ? { searchScore: -1, featuredScore: -1, createdAt: -1, _id: 1 }
        : { featuredScore: -1, createdAt: -1, _id: 1 };
  }
}

/**
 * Shared filtering, scoring, search and join stages. Only active products in
 * active stores and active categories are ever visible through the public API.
 */
function buildListPipeline(options: ProductListOptions): PipelineStage[] {
  const q = options.q?.trim();
  const hasSearch = Boolean(q);
  const stages: PipelineStage[] = [{ $match: { isActive: true } }, ...computedFieldsStages()];

  if (options.inStock) {
    stages.push({ $match: { inStock: true } });
  }
  if (options.discounted) {
    stages.push({ $match: { $expr: DISCOUNT_CONDITION } });
  }

  const priceMatch: Record<string, number> = {};
  if (options.minPrice !== undefined) priceMatch.$gte = options.minPrice;
  if (options.maxPrice !== undefined) priceMatch.$lte = options.maxPrice;
  if (Object.keys(priceMatch).length > 0) {
    stages.push({ $match: { effectivePrice: priceMatch } });
  }

  if (hasSearch && q) {
    const escaped = escapeRegExp(q);
    const contains = { $regex: escaped, $options: "i" };
    stages.push({
      $match: { $or: [{ name: contains }, { description: contains }] },
    });
    stages.push({
      $addFields: {
        // Name prefix beats name substring, which beats description-only hits.
        searchScore: {
          $switch: {
            branches: [
              {
                case: { $regexMatch: { input: "$name", regex: `^${escaped}`, options: "i" } },
                then: 4,
              },
              { case: { $regexMatch: { input: "$name", regex: escaped, options: "i" } }, then: 3 },
              {
                case: {
                  $regexMatch: { input: "$description", regex: escaped, options: "i" },
                },
                then: 1,
              },
            ],
            default: 0,
          },
        },
      },
    });
  }

  stages.push(
    {
      $lookup: {
        from: "stores",
        localField: "store",
        foreignField: "_id",
        pipeline: [{ $project: { name: 1, slug: 1, isActive: 1 } }],
        as: "storeDoc",
      },
    },
    { $unwind: "$storeDoc" },
    {
      $match: options.store
        ? { "storeDoc.isActive": true, "storeDoc.slug": options.store }
        : { "storeDoc.isActive": true },
    },
    {
      $lookup: {
        from: "categories",
        localField: "category",
        foreignField: "_id",
        pipeline: [{ $project: { name: 1, slug: 1, isActive: 1 } }],
        as: "categoryDoc",
      },
    },
    { $unwind: "$categoryDoc" },
    {
      $match: options.category
        ? { "categoryDoc.isActive": true, "categoryDoc.slug": options.category }
        : { "categoryDoc.isActive": true },
    },
  );

  return stages;
}

const LIST_PROJECTION = {
  _id: 0,
  id: { $toString: "$_id" },
  name: 1,
  slug: 1,
  description: 1,
  images: { $ifNull: ["$images", []] },
  unit: 1,
  regularPrice: 1,
  discountedPrice: { $cond: [DISCOUNT_CONDITION, "$discountedPrice", null] },
  effectivePrice: 1,
  discountPercent: 1,
  stock: 1,
  inStock: 1,
  lowStock: 1,
  category: {
    id: { $toString: "$categoryDoc._id" },
    name: "$categoryDoc.name",
    slug: "$categoryDoc.slug",
  },
  store: {
    id: { $toString: "$storeDoc._id" },
    name: "$storeDoc.name",
    slug: "$storeDoc.slug",
  },
  createdAt: 1,
  updatedAt: 1,
};

/**
 * Backend-powered catalogue listing: search, category/store/price/availability
 * /discount filters, sorting and pagination are all executed in MongoDB.
 */
export async function listProducts(options: ProductListOptions = {}): Promise<ProductListResult> {
  const sort = options.sort ?? "relevance";
  const page = options.page ?? 1;
  const limit = options.limit ?? 12;
  const skip = (page - 1) * limit;

  const stages = buildListPipeline(options);
  stages.push({
    $facet: {
      items: [
        { $sort: sortStageFor(sort, Boolean(options.q?.trim())) },
        { $skip: skip },
        { $limit: limit },
        { $project: LIST_PROJECTION },
      ],
      totalCount: [{ $count: "count" }],
    },
  });

  const [row] = await ProductModel.aggregate<ProductListFacetRow>(stages);
  const total = row?.totalCount[0]?.count ?? 0;

  return {
    products: row?.items ?? [],
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

const DETAIL_STORE_LOOKUP: PipelineStage.Lookup = {
  $lookup: {
    from: "stores",
    localField: "store",
    foreignField: "_id",
    pipeline: [
      {
        $project: {
          name: 1,
          slug: 1,
          isActive: 1,
          description: 1,
          logoUrl: 1,
          coverUrl: 1,
          address: 1,
          phone: 1,
          openingHours: 1,
        },
      },
    ],
    as: "storeDoc",
  },
};

const DETAIL_CATEGORY_LOOKUP: PipelineStage.Lookup = {
  $lookup: {
    from: "categories",
    localField: "category",
    foreignField: "_id",
    pipeline: [{ $project: { name: 1, slug: 1, isActive: 1, description: 1 } }],
    as: "categoryDoc",
  },
};

const DETAIL_PROJECTION = {
  _id: 0,
  id: { $toString: "$_id" },
  name: 1,
  slug: 1,
  description: 1,
  images: { $ifNull: ["$images", []] },
  unit: 1,
  regularPrice: 1,
  discountedPrice: { $cond: [DISCOUNT_CONDITION, "$discountedPrice", null] },
  effectivePrice: 1,
  discountPercent: 1,
  stock: 1,
  inStock: 1,
  lowStock: 1,
  category: {
    id: { $toString: "$categoryDoc._id" },
    name: "$categoryDoc.name",
    slug: "$categoryDoc.slug",
    description: { $ifNull: ["$categoryDoc.description", null] },
  },
  store: {
    id: { $toString: "$storeDoc._id" },
    name: "$storeDoc.name",
    slug: "$storeDoc.slug",
    description: { $ifNull: ["$storeDoc.description", null] },
    logoUrl: { $ifNull: ["$storeDoc.logoUrl", null] },
    coverUrl: { $ifNull: ["$storeDoc.coverUrl", null] },
    address: "$storeDoc.address",
    phone: "$storeDoc.phone",
    openingHours: { $ifNull: ["$storeDoc.openingHours", null] },
  },
  createdAt: 1,
  updatedAt: 1,
};

/**
 * Public product detail by slug. Inactive products (or products whose store
 * or category is inactive) are hidden behind the same 404 as missing slugs.
 */
export async function getProductBySlug(slug: string): Promise<ProductDetailResult> {
  const normalizedSlug = slug.trim().toLowerCase();

  const [product] = await ProductModel.aggregate<ProductDetail>([
    { $match: { slug: normalizedSlug, isActive: true } },
    ...computedFieldsStages(),
    DETAIL_STORE_LOOKUP,
    { $unwind: "$storeDoc" },
    { $match: { "storeDoc.isActive": true } },
    DETAIL_CATEGORY_LOOKUP,
    { $unwind: "$categoryDoc" },
    { $match: { "categoryDoc.isActive": true } },
    { $project: DETAIL_PROJECTION },
  ]);

  if (!product) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  const relatedResult = await listProducts({
    category: product.category.slug,
    sort: "featured",
    page: 1,
    limit: 5,
  });
  const related = relatedResult.products.filter((item) => item.id !== product.id).slice(0, 4);

  return { product, related };
}
