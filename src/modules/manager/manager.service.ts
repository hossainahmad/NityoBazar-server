import mongoose, { Types } from "mongoose";
import type { HydratedDocument, PipelineStage } from "mongoose";

import { AppError } from "../../lib/app-error.js";
import type { PaginationMeta } from "../../lib/api-response.js";
import { escapeRegExp } from "../../lib/escape-regexp.js";
import { CartModel } from "../carts/cart.model.js";
import { CategoryModel } from "../categories/category.model.js";
import {
  OrderModel,
  type OrderPaymentStatus,
  type OrderStatus,
} from "../orders/order.model.js";
import { restoreStockForItems } from "../orders/order-stock.js";
import {
  toPublicOrder,
  type PublicOrder,
  type PublicOrderStore,
} from "../orders/order.presenter.js";
import { PaymentModel } from "../payments/payment.model.js";
import { recordTransaction } from "../payments/transaction.helper.js";
import { ProductModel, type Product } from "../products/product.model.js";
import { StoreModel, type Store } from "../stores/store.model.js";
import { UserModel } from "../users/user.model.js";
import type {
  CreateManagerProductInput,
  ListManagerOrdersQuery,
  ListManagerProductsQuery,
  ManagerProductSort,
  ManagerProductStatus,
  UpdateManagerInventoryInput,
  UpdateManagerOrderStatusInput,
  UpdateManagerProductInput,
  UpdateManagerStoreInput,
} from "./manager.validation.js";

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;
const LEADING_SLUG_MAX_LENGTH = 120;

type OrderForPresentation = Parameters<typeof toPublicOrder>[0] & {
  store: Types.ObjectId | string | { toString(): string };
  customer: Types.ObjectId | string | { toString(): string };
};

function toObjectId(value: string): Types.ObjectId | null {
  return OBJECT_ID_PATTERN.test(value) ? new Types.ObjectId(value) : null;
}

function validationError(field: string, message: string): AppError {
  return new AppError(422, "VALIDATION_ERROR", "The request contains invalid data.", {
    issues: [{ path: field, message, code: "custom" }],
  });
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Resolves the store assigned to the signed-in manager. Never trusts a store
 * id from the request — every manager query is scoped to this document.
 */
async function requireManagerStore(managerId: string): Promise<Store> {
  const managerObjectId = toObjectId(managerId);
  const store = managerObjectId
    ? await StoreModel.findOne({ manager: managerObjectId }).lean()
    : null;

  if (!store) {
    throw new AppError(
      404,
      "MANAGER_STORE_NOT_FOUND",
      "No store is assigned to your manager account yet. Please contact an administrator.",
    );
  }

  return store;
}

function toOrderStoreSummary(store: Store): PublicOrderStore {
  return {
    id: store._id.toString(),
    name: store.name,
    slug: store.slug,
    logoUrl: store.logoUrl ?? null,
    address: store.address ?? null,
    phone: store.phone ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* Store & overview                                                           */
/* -------------------------------------------------------------------------- */

export interface ManagerStore {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  logoUrl: string | null;
  coverUrl: string | null;
  address: string;
  phone: string;
  openingHours: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  productCount: number;
  activeProductCount: number;
  lowStockCount: number;
  outOfStockCount: number;
}

interface StoreProductStats {
  totalProducts: number;
  activeProducts: number;
  availableProducts: number;
  lowStockProducts: number;
  outOfStockProducts: number;
}

async function loadStoreProductStats(storeId: Types.ObjectId): Promise<StoreProductStats> {
  const [row] = await ProductModel.aggregate<{
    totalProducts: Array<{ count: number }>;
    activeProducts: Array<{ count: number }>;
    availableProducts: Array<{ count: number }>;
    lowStockProducts: Array<{ count: number }>;
    outOfStockProducts: Array<{ count: number }>;
  }>([
    { $match: { store: storeId } },
    {
      $facet: {
        totalProducts: [{ $count: "count" }],
        activeProducts: [{ $match: { isActive: true } }, { $count: "count" }],
        availableProducts: [
          { $match: { isActive: true, stock: { $gt: 0 } } },
          { $count: "count" },
        ],
        lowStockProducts: [
          {
            $match: {
              isActive: true,
              stock: { $gt: 0 },
              $expr: { $lte: ["$stock", "$lowStockThreshold"] },
            },
          },
          { $count: "count" },
        ],
        outOfStockProducts: [
          { $match: { isActive: true, stock: { $lte: 0 } } },
          { $count: "count" },
        ],
      },
    },
  ]);

  return {
    totalProducts: row?.totalProducts[0]?.count ?? 0,
    activeProducts: row?.activeProducts[0]?.count ?? 0,
    availableProducts: row?.availableProducts[0]?.count ?? 0,
    lowStockProducts: row?.lowStockProducts[0]?.count ?? 0,
    outOfStockProducts: row?.outOfStockProducts[0]?.count ?? 0,
  };
}

function toManagerStore(store: Store, stats: StoreProductStats): ManagerStore {
  return {
    id: store._id.toString(),
    name: store.name,
    slug: store.slug,
    description: store.description ?? null,
    logoUrl: store.logoUrl ?? null,
    coverUrl: store.coverUrl ?? null,
    address: store.address,
    phone: store.phone,
    openingHours: store.openingHours ?? null,
    isActive: store.isActive,
    createdAt: store.createdAt,
    updatedAt: store.updatedAt,
    productCount: stats.totalProducts,
    activeProductCount: stats.activeProducts,
    lowStockCount: stats.lowStockProducts,
    outOfStockCount: stats.outOfStockProducts,
  };
}

export async function getManagerStore(managerId: string): Promise<{ store: ManagerStore }> {
  const store = await requireManagerStore(managerId);
  const stats = await loadStoreProductStats(store._id);
  return { store: toManagerStore(store, stats) };
}

export async function updateManagerStore(
  managerId: string,
  input: UpdateManagerStoreInput,
): Promise<{ store: ManagerStore }> {
  const store = await requireManagerStore(managerId);

  // Only the whitelisted profile fields are editable; slug, isActive and
  // manager assignment stay admin-controlled.
  const updates: Partial<
    Pick<
      Store,
      "name" | "description" | "logoUrl" | "coverUrl" | "address" | "phone" | "openingHours"
    >
  > = {};

  if (input.name !== undefined) updates.name = input.name;
  if (input.description !== undefined) updates.description = input.description;
  if (input.logoUrl !== undefined) updates.logoUrl = input.logoUrl;
  if (input.coverUrl !== undefined) updates.coverUrl = input.coverUrl;
  if (input.address !== undefined) updates.address = input.address;
  if (input.phone !== undefined) updates.phone = input.phone;
  if (input.openingHours !== undefined) updates.openingHours = input.openingHours;

  if (Object.keys(updates).length === 0) {
    throw validationError("", "Provide at least one store field to update.");
  }

  const updated = await StoreModel.findByIdAndUpdate(
    store._id,
    { $set: updates },
    { returnDocument: "after", runValidators: true },
  ).lean();

  if (!updated) {
    throw new AppError(
      404,
      "MANAGER_STORE_NOT_FOUND",
      "No store is assigned to your manager account yet. Please contact an administrator.",
    );
  }

  const stats = await loadStoreProductStats(updated._id);
  return { store: toManagerStore(updated, stats) };
}

/* -------------------------------------------------------------------------- */
/* Manager order presentation                                                 */
/* -------------------------------------------------------------------------- */

export interface ManagerOrderCustomer {
  id: string;
  name: string;
  email: string;
  phone: string | null;
}

export interface ManagerOrder extends PublicOrder {
  customer: ManagerOrderCustomer;
}

async function loadOrderCustomers(
  orders: Array<Pick<OrderForPresentation, "customer">>,
): Promise<Map<string, ManagerOrderCustomer>> {
  const ids = [
    ...new Set(orders.map((order) => order.customer.toString())),
  ].filter((id) => OBJECT_ID_PATTERN.test(id));

  if (ids.length === 0) return new Map();

  const users = await UserModel.find({
    _id: mongoose.trusted({ $in: ids }),
  })
    .select({ name: 1, email: 1, phone: 1 })
    .lean();

  return new Map(
    users.map((user) => [
      user._id.toString(),
      {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        phone: user.phone ?? null,
      },
    ]),
  );
}

async function presentManagerOrders(
  orders: OrderForPresentation[],
  storeSummary: PublicOrderStore,
): Promise<ManagerOrder[]> {
  const customerMap = await loadOrderCustomers(orders);

  return orders.map((order) => {
    const customerId = order.customer.toString();
    const customer: ManagerOrderCustomer = customerMap.get(customerId) ?? {
      id: customerId,
      name: order.deliveryAddress.name,
      email: "",
      phone: order.deliveryAddress.phone ?? null,
    };

    return {
      ...toPublicOrder(order, storeSummary),
      customer,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Manager products                                                           */
/* -------------------------------------------------------------------------- */

export interface ManagerProductCategory {
  id: string;
  name: string;
  slug: string;
}

export interface ManagerProductStore {
  id: string;
  name: string;
  slug: string;
}

export interface ManagerProduct {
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
  lowStockThreshold: number;
  inStock: boolean;
  lowStock: boolean;
  isActive: boolean;
  category: ManagerProductCategory;
  store: ManagerProductStore;
  createdAt: Date;
  updatedAt: Date;
}

type RawManagerProduct = Omit<ManagerProduct, "store"> & {
  storeId: string;
};

const DISCOUNT_CONDITION = {
  $and: [
    { $isNumber: "$discountedPrice" },
    { $gt: ["$regularPrice", 0] },
    { $lt: ["$discountedPrice", "$regularPrice"] },
  ],
};

function computedProductStages(): PipelineStage[] {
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
      },
    },
  ];
}

const CATEGORY_LOOKUP: PipelineStage.Lookup = {
  $lookup: {
    from: "categories",
    localField: "category",
    foreignField: "_id",
    pipeline: [{ $project: { name: 1, slug: 1, isActive: 1 } }],
    as: "categoryDoc",
  },
};

const MANAGER_PRODUCT_PROJECTION = {
  _id: 0,
  id: { $toString: "$_id" },
  name: 1,
  slug: 1,
  description: 1,
  images: { $ifNull: ["$images", []] },
  unit: 1,
  regularPrice: 1,
  discountedPrice: { $cond: [{ $isNumber: "$discountedPrice" }, "$discountedPrice", null] },
  effectivePrice: 1,
  discountPercent: 1,
  stock: 1,
  lowStockThreshold: 1,
  inStock: 1,
  lowStock: 1,
  isActive: 1,
  category: {
    id: { $toString: { $ifNull: ["$categoryDoc._id", "$category"] } },
    name: { $ifNull: ["$categoryDoc.name", "Uncategorised"] },
    slug: { $ifNull: ["$categoryDoc.slug", "uncategorised"] },
  },
  storeId: { $toString: "$store" },
  createdAt: 1,
  updatedAt: 1,
};

function toManagerProductStore(store: Store): ManagerProductStore {
  return { id: store._id.toString(), name: store.name, slug: store.slug };
}

function withStore(raw: RawManagerProduct, store: ManagerProductStore): ManagerProduct {
  const { storeId: _storeId, ...product } = raw;
  void _storeId;
  return { ...product, store };
}

function productStatusMatch(status: ManagerProductStatus): PipelineStage.Match | null {
  switch (status) {
    case "in_stock":
      return { $match: { isActive: true, stock: { $gt: 0 } } };
    case "low_stock":
      return {
        $match: {
          isActive: true,
          stock: { $gt: 0 },
          $expr: { $lte: ["$stock", "$lowStockThreshold"] },
        },
      };
    case "out_of_stock":
      return { $match: { isActive: true, stock: { $lte: 0 } } };
    case "inactive":
      return { $match: { isActive: false } };
    case "all":
    default:
      return null;
  }
}

function productSortStage(sort: ManagerProductSort): Record<string, 1 | -1> {
  switch (sort) {
    case "name_asc":
      return { name: 1, _id: 1 };
    case "price_asc":
      return { effectivePrice: 1, createdAt: -1, _id: 1 };
    case "price_desc":
      return { effectivePrice: -1, createdAt: -1, _id: 1 };
    case "stock_asc":
      return { stock: 1, name: 1, _id: 1 };
    case "stock_desc":
      return { stock: -1, name: 1, _id: 1 };
    case "newest":
    default:
      return { createdAt: -1, _id: -1 };
  }
}

export interface ManagerProductListResult {
  products: ManagerProduct[];
  meta: PaginationMeta;
}

export async function listManagerProducts(
  managerId: string,
  query: ListManagerProductsQuery,
): Promise<ManagerProductListResult> {
  const store = await requireManagerStore(managerId);
  const storeSummary = toManagerProductStore(store);
  const skip = (query.page - 1) * query.limit;

  const stages: PipelineStage[] = [
    { $match: { store: store._id } },
    ...computedProductStages(),
  ];

  const statusMatch = productStatusMatch(query.status);
  if (statusMatch) stages.push(statusMatch);

  if (query.q) {
    const contains = { $regex: escapeRegExp(query.q), $options: "i" };
    stages.push({
      $match: { $or: [{ name: contains }, { description: contains }] },
    });
  }

  stages.push(CATEGORY_LOOKUP, {
    $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true },
  });

  if (query.category) {
    stages.push({ $match: { "categoryDoc.slug": query.category } });
  }

  stages.push({
    $facet: {
      items: [
        { $sort: productSortStage(query.sort) },
        { $skip: skip },
        { $limit: query.limit },
        { $project: MANAGER_PRODUCT_PROJECTION },
      ],
      totalCount: [{ $count: "count" }],
    },
  });

  const [row] = await ProductModel.aggregate<{
    items: RawManagerProduct[];
    totalCount: Array<{ count: number }>;
  }>(stages);

  const total = row?.totalCount[0]?.count ?? 0;

  return {
    products: (row?.items ?? []).map((item) => withStore(item, storeSummary)),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

async function loadManagerProduct(
  store: Store,
  productId: string,
): Promise<ManagerProduct> {
  const productObjectId = toObjectId(productId);
  if (!productObjectId) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  const [raw] = await ProductModel.aggregate<RawManagerProduct>([
    { $match: { _id: productObjectId, store: store._id } },
    ...computedProductStages(),
    CATEGORY_LOOKUP,
    { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
    { $project: MANAGER_PRODUCT_PROJECTION },
  ]);

  if (!raw) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  return withStore(raw, toManagerProductStore(store));
}

export async function getManagerProduct(
  managerId: string,
  productId: string,
): Promise<{ product: ManagerProduct }> {
  const store = await requireManagerStore(managerId);
  const product = await loadManagerProduct(store, productId);
  return { product };
}

async function requireActiveCategory(categoryId: string) {
  const categoryObjectId = toObjectId(categoryId);
  const category = categoryObjectId
    ? await CategoryModel.findById(categoryObjectId).lean()
    : null;

  if (!category) {
    throw new AppError(404, "CATEGORY_NOT_FOUND", "Selected category was not found.");
  }
  if (!category.isActive) {
    throw new AppError(422, "CATEGORY_INACTIVE", "Selected category is not available.");
  }

  return category;
}

function slugifyProductName(name: string): string {
  const normalized = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const slug = normalized
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, LEADING_SLUG_MAX_LENGTH)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "product";
}

async function createProductWithUniqueSlug(
  fields: Omit<Product, "_id" | "slug" | "createdAt" | "updatedAt">,
  name: string,
): Promise<HydratedDocument<Product>> {
  const baseSlug = slugifyProductName(name);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    let slug = baseSlug;
    let suffix = 1;
    while (await ProductModel.exists({ slug })) {
      suffix += 1;
      slug = `${baseSlug}-${suffix}`;
    }

    try {
      return await ProductModel.create({ ...fields, slug });
    } catch (error) {
      if (isDuplicateKeyError(error) && attempt < 4) continue;
      throw error;
    }
  }

  throw new AppError(
    409,
    "CONFLICT",
    "A product with a similar name was created at the same time. Please try again.",
  );
}

export async function createManagerProduct(
  managerId: string,
  input: CreateManagerProductInput,
): Promise<{ product: ManagerProduct }> {
  const store = await requireManagerStore(managerId);
  const managerObjectId = toObjectId(managerId);
  if (!managerObjectId) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
  }

  const category = await requireActiveCategory(input.category);

  const created = await createProductWithUniqueSlug(
    {
      store: store._id,
      category: category._id,
      name: input.name,
      description: input.description,
      images: input.images,
      unit: input.unit,
      regularPrice: input.regularPrice,
      discountedPrice: input.discountedPrice ?? null,
      stock: input.stock,
      lowStockThreshold: input.lowStockThreshold,
      isActive: input.isActive,
      createdBy: managerObjectId,
    },
    input.name,
  );

  const product = await loadManagerProduct(store, created._id.toString());
  return { product };
}

export async function updateManagerProduct(
  managerId: string,
  productId: string,
  input: UpdateManagerProductInput,
): Promise<{ product: ManagerProduct }> {
  const store = await requireManagerStore(managerId);
  const productObjectId = toObjectId(productId);
  const product = productObjectId
    ? await ProductModel.findOne({ _id: productObjectId, store: store._id })
    : null;

  if (!product) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  if (input.category !== undefined) {
    const category = await requireActiveCategory(input.category);
    product.category = category._id;
  }

  const nextRegularPrice = input.regularPrice ?? product.regularPrice;
  const nextDiscountedPrice =
    input.discountedPrice !== undefined
      ? input.discountedPrice
      : (product.discountedPrice ?? null);

  if (nextDiscountedPrice !== null && nextDiscountedPrice > nextRegularPrice) {
    throw validationError(
      "discountedPrice",
      "Discounted price cannot be greater than the regular price.",
    );
  }

  if (input.name !== undefined) product.name = input.name;
  if (input.description !== undefined) product.description = input.description;
  if (input.unit !== undefined) product.unit = input.unit;
  if (input.regularPrice !== undefined) product.regularPrice = input.regularPrice;
  if (input.discountedPrice !== undefined) product.discountedPrice = input.discountedPrice;
  if (input.lowStockThreshold !== undefined) {
    product.lowStockThreshold = input.lowStockThreshold;
  }
  if (input.images !== undefined) product.images = input.images;
  if (input.isActive !== undefined) product.isActive = input.isActive;

  await product.save();

  const updated = await loadManagerProduct(store, product._id.toString());
  return { product: updated };
}

export async function updateManagerInventory(
  managerId: string,
  productId: string,
  input: UpdateManagerInventoryInput,
): Promise<{ product: ManagerProduct }> {
  const store = await requireManagerStore(managerId);
  const productObjectId = toObjectId(productId);
  const product = productObjectId
    ? await ProductModel.findOne({ _id: productObjectId, store: store._id })
    : null;

  if (!product) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  product.stock = input.stock;
  if (input.lowStockThreshold !== undefined) {
    product.lowStockThreshold = input.lowStockThreshold;
  }

  await product.save();

  const updated = await loadManagerProduct(store, product._id.toString());
  return { product: updated };
}

export async function deleteManagerProduct(
  managerId: string,
  productId: string,
): Promise<{ deleted: true; productId: string }> {
  const store = await requireManagerStore(managerId);
  const productObjectId = toObjectId(productId);
  const deleted = productObjectId
    ? await ProductModel.findOneAndDelete({ _id: productObjectId, store: store._id }).lean()
    : null;

  if (!deleted) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  // Remove the product from customer carts; historical orders keep their
  // immutable line snapshots and are intentionally untouched.
  await CartModel.updateMany(
    { "items.product": deleted._id },
    { $pull: { items: { product: deleted._id } } },
  );

  return { deleted: true, productId: deleted._id.toString() };
}

/* -------------------------------------------------------------------------- */
/* Manager orders                                                             */
/* -------------------------------------------------------------------------- */

export const MANAGER_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "cancelled"],
  processing: ["ready_for_delivery"],
  ready_for_delivery: ["out_for_delivery"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelled: [],
};

const DEFAULT_MANAGER_CANCEL_NOTE = "Cancelled by store manager.";

export interface ManagerOverview {
  totalProducts: number;
  availableProducts: number;
  lowStockProducts: number;
  outOfStockProducts: number;
  totalOrders: number;
  pendingOrders: number;
  completedOrders: number;
  totalSales: number;
  recentOrders: ManagerOrder[];
}

export async function getManagerOverview(
  managerId: string,
): Promise<{ overview: ManagerOverview; store: ManagerStore }> {
  const store = await requireManagerStore(managerId);
  const storeSummary = toOrderStoreSummary(store);

  const [productStats, orderRow] = await Promise.all([
    loadStoreProductStats(store._id),
    OrderModel.aggregate<{
      totalOrders: Array<{ count: number }>;
      pendingOrders: Array<{ count: number }>;
      completedOrders: Array<{ count: number }>;
      totalSales: Array<{ total: number }>;
      recentOrders: OrderForPresentation[];
    }>([
      { $match: { store: store._id } },
      {
        $facet: {
          totalOrders: [{ $count: "count" }],
          pendingOrders: [{ $match: { status: "pending" } }, { $count: "count" }],
          completedOrders: [{ $match: { status: "delivered" } }, { $count: "count" }],
          totalSales: [
            { $match: { status: "delivered" } },
            { $group: { _id: null, total: { $sum: "$total" } } },
          ],
          recentOrders: [{ $sort: { createdAt: -1, _id: -1 } }, { $limit: 5 }],
        },
      },
    ]).then((rows) => rows[0]),
  ]);

  const recentOrders = await presentManagerOrders(orderRow?.recentOrders ?? [], storeSummary);

  return {
    overview: {
      totalProducts: productStats.totalProducts,
      availableProducts: productStats.availableProducts,
      lowStockProducts: productStats.lowStockProducts,
      outOfStockProducts: productStats.outOfStockProducts,
      totalOrders: orderRow?.totalOrders[0]?.count ?? 0,
      pendingOrders: orderRow?.pendingOrders[0]?.count ?? 0,
      completedOrders: orderRow?.completedOrders[0]?.count ?? 0,
      totalSales: orderRow?.totalSales[0]?.total ?? 0,
      recentOrders,
    },
    store: toManagerStore(store, productStats),
  };
}

export interface ManagerOrderListResult {
  orders: ManagerOrder[];
  meta: PaginationMeta;
}

export async function listManagerOrders(
  managerId: string,
  query: ListManagerOrdersQuery,
): Promise<ManagerOrderListResult> {
  const store = await requireManagerStore(managerId);
  const storeSummary = toOrderStoreSummary(store);
  const skip = (query.page - 1) * query.limit;

  const filter: Record<string, unknown> = { store: store._id };
  if (query.status !== "all") {
    filter.status = query.status;
  }

  if (query.q) {
    const pattern = new RegExp(escapeRegExp(query.q), "i");
    const matchingUsers = await UserModel.find({
      $or: [{ name: pattern }, { email: pattern }],
    })
      .select({ _id: 1 })
      .limit(200)
      .lean();

    const or: Array<Record<string, unknown>> = [
      { orderNumber: pattern },
      { "deliveryAddress.name": pattern },
      { "deliveryAddress.phone": pattern },
    ];
    if (matchingUsers.length > 0) {
      or.push({ customer: mongoose.trusted({ $in: matchingUsers.map((user) => user._id) }) });
    }
    filter.$or = or;
  }

  const [orders, total] = await Promise.all([
    OrderModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    OrderModel.countDocuments(filter),
  ]);

  return {
    orders: await presentManagerOrders(
      orders as unknown as OrderForPresentation[],
      storeSummary,
    ),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getManagerOrder(
  managerId: string,
  orderId: string,
): Promise<{ order: ManagerOrder }> {
  const store = await requireManagerStore(managerId);
  const orderObjectId = toObjectId(orderId);
  const order = orderObjectId
    ? await OrderModel.findOne({ _id: orderObjectId, store: store._id }).lean()
    : null;

  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const [presented] = await presentManagerOrders(
    [order as unknown as OrderForPresentation],
    toOrderStoreSummary(store),
  );

  if (!presented) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  return { order: presented };
}

async function loadCheckoutGroupOrderNumbers(
  checkoutGroup: string,
  session: mongoose.ClientSession,
): Promise<string[]> {
  const orders = await OrderModel.find({ checkoutGroup })
    .select({ orderNumber: 1 })
    .session(session)
    .lean();
  return orders.map((order) => order.orderNumber);
}

export async function updateManagerOrderStatus(
  managerId: string,
  orderId: string,
  input: UpdateManagerOrderStatusInput,
): Promise<{ order: ManagerOrder }> {
  const store = await requireManagerStore(managerId);
  const orderObjectId = toObjectId(orderId);
  const managerObjectId = toObjectId(managerId);

  if (!orderObjectId || !managerObjectId) {
    throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
  }

  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const order = await OrderModel.findOne({ _id: orderObjectId, store: store._id })
        .session(session)
        .lean();

      if (!order) {
        throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
      }

      const from = order.status;
      const to = input.status;
      const allowedNext = MANAGER_ORDER_TRANSITIONS[from];

      if (!allowedNext.includes(to)) {
        throw new AppError(
          409,
          "INVALID_ORDER_STATUS_TRANSITION",
          `Order status cannot change from ${from} to ${to}.`,
          { from, to, allowedNext: [...allowedNext] },
        );
      }

      const now = new Date();

      if (to === "cancelled") {
        const note = input.note ?? DEFAULT_MANAGER_CANCEL_NOTE;
        const payment = await PaymentModel.findOne({
          checkoutGroup: order.checkoutGroup,
          customer: order.customer,
        }).session(session);

        let orderPaymentStatus: OrderPaymentStatus;
        if (order.paymentMethod === "cod") {
          orderPaymentStatus = "unpaid";
        } else if (payment?.status === "paid") {
          // Phase 6 records the refund request; settlement/refund tooling is Phase 7.
          orderPaymentStatus = "refund_pending";
        } else {
          orderPaymentStatus = "failed";
        }

        const updated = await OrderModel.findOneAndUpdate(
          { _id: orderObjectId, store: store._id, status: from },
          {
            $set: {
              status: "cancelled",
              paymentStatus: orderPaymentStatus,
              cancelledBy: managerObjectId,
              cancelReason: input.note ?? null,
            },
            $push: {
              statusHistory: {
                status: "cancelled",
                at: now,
                by: managerObjectId,
                note,
              },
            },
          },
          { session, returnDocument: "after" },
        ).lean();

        if (!updated) {
          throw new AppError(
            409,
            "ORDER_STATUS_CHANGED",
            "The order status changed while you were updating it. Refresh and try again.",
          );
        }

        await restoreStockForItems(order.items, session);

        if (payment && payment.status === "pending") {
          // A shared checkout payment is only cancelled once no other active
          // order in the checkout group still relies on it.
          const remainingActive = await OrderModel.countDocuments({
            checkoutGroup: order.checkoutGroup,
            _id: mongoose.trusted({ $ne: order._id }),
            status: mongoose.trusted({ $ne: "cancelled" }),
          }).session(session);

          if (remainingActive === 0) {
            payment.status = "cancelled";
            payment.failureReason = note;
            await payment.save({ session });

            await recordTransaction({
              transactionId: `${payment.paymentNumber}-CANCELLED`,
              payment: payment._id,
              checkoutGroup: payment.checkoutGroup,
              orderNumbers: await loadCheckoutGroupOrderNumbers(payment.checkoutGroup, session),
              customer: payment.customer,
              amount: payment.amount,
              method: payment.method,
              status: "cancelled",
              providerStatus: "manager_cancelled",
              rawMeta: { reason: input.note ?? null },
              session,
            });
          }
        }

        return;
      }

      const setFields: Record<string, unknown> = { status: to };
      const settleCodPayment =
        to === "delivered" && order.paymentMethod === "cod" && order.paymentStatus !== "paid";

      if (settleCodPayment) {
        setFields.paymentStatus = "paid";
      }

      const updated = await OrderModel.findOneAndUpdate(
        { _id: orderObjectId, store: store._id, status: from },
        {
          $set: setFields,
          $push: {
            statusHistory: {
              status: to,
              at: now,
              by: managerObjectId,
              note: input.note ?? null,
            },
          },
        },
        { session, returnDocument: "after" },
      ).lean();

      if (!updated) {
        throw new AppError(
          409,
          "ORDER_STATUS_CHANGED",
          "The order status changed while you were updating it. Refresh and try again.",
        );
      }

      if (settleCodPayment) {
        const payment = await PaymentModel.findOne({
          checkoutGroup: order.checkoutGroup,
          customer: order.customer,
        }).session(session);

        if (payment && payment.status === "pending") {
          // Settle the shared COD payment only when every order in the group
          // has been delivered (any cancelled sibling needs Phase 7 handling).
          const outstanding = await OrderModel.countDocuments({
            checkoutGroup: order.checkoutGroup,
            status: mongoose.trusted({ $ne: "delivered" }),
          }).session(session);

          if (outstanding === 0) {
            payment.status = "paid";
            payment.paidAt = now;
            payment.failureReason = null;
            await payment.save({ session });

            await recordTransaction({
              transactionId: `${payment.paymentNumber}-COD-COLLECTED`,
              payment: payment._id,
              checkoutGroup: payment.checkoutGroup,
              orderNumbers: await loadCheckoutGroupOrderNumbers(payment.checkoutGroup, session),
              customer: payment.customer,
              amount: payment.amount,
              method: payment.method,
              status: "success",
              providerStatus: "cash_on_delivery_collected",
              occurredAt: now,
              rawMeta: null,
              session,
            });
          }
        }
      }
    });
  } finally {
    await session.endSession();
  }

  return getManagerOrder(managerId, orderId);
}
