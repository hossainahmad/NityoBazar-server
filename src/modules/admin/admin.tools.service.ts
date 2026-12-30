import mongoose, { Types } from "mongoose";

import { AppError } from "../../lib/app-error.js";
import type { PaginationMeta } from "../../lib/api-response.js";
import { escapeRegExp } from "../../lib/escape-regexp.js";
import { CategoryModel, type Category } from "../categories/category.model.js";
import {
  OrderModel,
  ORDER_STATUSES,
  type OrderStatus,
  type PaymentMethod,
} from "../orders/order.model.js";
import { PaymentModel } from "../payments/payment.model.js";
import { TransactionModel, type TransactionStatus } from "../payments/transaction.model.js";
import { ProductModel } from "../products/product.model.js";
import { StoreModel, type Store } from "../stores/store.model.js";
import { UserModel, type UserStatus } from "../users/user.model.js";
import type {
  AnalyticsQuery,
  CreateAdminCategoryInput,
  CreateAdminStoreInput,
  ListAdminStoresQuery,
  ListAdminTransactionsQuery,
  UpdateAdminCategoryInput,
  UpdateAdminStoreInput,
} from "./admin.validation.js";

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;
const DUPLICATE_KEY_CODE = 11000;

function toObjectId(value: string | null | undefined): Types.ObjectId | null {
  if (!value || !OBJECT_ID_PATTERN.test(value)) return null;
  return new Types.ObjectId(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === DUPLICATE_KEY_CODE
  );
}

/* -------------------------------------------------------------------------- */
/* Overview                                                                   */
/* -------------------------------------------------------------------------- */

export interface AdminOverview {
  totalCustomers: number;
  activeCustomers: number;
  pendingManagers: number;
  activeManagers: number;
  totalManagers: number;
  totalStores: number;
  activeStores: number;
  totalCategories: number;
  activeCategories: number;
  totalProducts: number;
  activeProducts: number;
  lowStockProducts: number;
  outOfStockProducts: number;
  totalOrders: number;
  pendingOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  totalRevenue: number;
  totalTransactions: number;
  successfulTransactions: number;
  recentOrders: AdminRecentOrder[];
}

export interface AdminRecentOrder {
  id: string;
  orderNumber: string;
  storeName: string | null;
  customerName: string;
  total: number;
  status: OrderStatus;
  paymentStatus: string;
  createdAt: Date;
}

export async function getAdminOverview(): Promise<{ overview: AdminOverview }> {
  const [
    userCounts,
    storeCounts,
    categoryCounts,
    productFacet,
    orderFacet,
    transactionCounts,
    recentOrderDocs,
  ] = await Promise.all([
    UserModel.aggregate<{ _id: { role: string; status: string }; count: number }>([
      { $group: { _id: { role: "$role", status: "$status" }, count: { $sum: 1 } } },
    ]),
    StoreModel.aggregate<{ _id: null; totalStores: number; activeStores: number }>([
      {
        $group: {
          _id: null,
          totalStores: { $sum: 1 },
          activeStores: { $sum: { $cond: ["$isActive", 1, 0] } },
        },
      },
    ]),
    CategoryModel.aggregate<{ _id: null; totalCategories: number; activeCategories: number }>([
      {
        $group: {
          _id: null,
          totalCategories: { $sum: 1 },
          activeCategories: { $sum: { $cond: ["$isActive", 1, 0] } },
        },
      },
    ]),
    ProductModel.aggregate<{
      totalProducts: Array<{ count: number }>;
      activeProducts: Array<{ count: number }>;
      lowStockProducts: Array<{ count: number }>;
      outOfStockProducts: Array<{ count: number }>;
    }>([
      {
        $facet: {
          totalProducts: [{ $count: "count" }],
          activeProducts: [{ $match: { isActive: true } }, { $count: "count" }],
          lowStockProducts: [
            { $match: { isActive: true, stock: { $gt: 0 }, $expr: { $lte: ["$stock", "$lowStockThreshold"] } } },
            { $count: "count" },
          ],
          outOfStockProducts: [
            { $match: { isActive: true, stock: { $lte: 0 } } },
            { $count: "count" },
          ],
        },
      },
    ]).then((rows) => rows[0]),
    OrderModel.aggregate<{
      totalOrders: Array<{ count: number }>;
      pendingOrders: Array<{ count: number }>;
      deliveredOrders: Array<{ count: number }>;
      cancelledOrders: Array<{ count: number }>;
      totalRevenue: Array<{ total: number }>;
    }>([
      {
        $facet: {
          totalOrders: [{ $count: "count" }],
          pendingOrders: [{ $match: { status: "pending" } }, { $count: "count" }],
          deliveredOrders: [{ $match: { status: "delivered" } }, { $count: "count" }],
          cancelledOrders: [{ $match: { status: "cancelled" } }, { $count: "count" }],
          totalRevenue: [
            { $match: { status: "delivered" } },
            { $group: { _id: null, total: { $sum: "$total" } } },
          ],
        },
      },
    ]).then((rows) => rows[0]),
    TransactionModel.aggregate<{ _id: null; totalTransactions: number; successfulTransactions: number }>([
      {
        $group: {
          _id: null,
          totalTransactions: { $sum: 1 },
          successfulTransactions: { $sum: { $cond: [{ $eq: ["$status", "success"] }, 1, 0] } },
        },
      },
    ]),
    OrderModel.find()
      .sort({ createdAt: -1, _id: -1 })
      .limit(5)
      .select({ orderNumber: 1, store: 1, customer: 1, total: 1, status: 1, paymentStatus: 1, createdAt: 1 })
      .lean(),
  ]);

  const roleStatus = new Map(userCounts.map((row) => [`${row._id.role}:${row._id.status}`, row.count]));
  const countRoleStatus = (role: string, status?: UserStatus) => {
    if (status) return roleStatus.get(`${role}:${status}`) ?? 0;
    return [...roleStatus.entries()]
      .filter(([key]) => key.startsWith(`${role}:`))
      .reduce((sum, [, count]) => sum + count, 0);
  };

  const storeRow = storeCounts[0];
  const categoryRow = categoryCounts[0];
  const transactionRow = transactionCounts[0];

  const storeIds = recentOrderDocs.map((order) => order.store);
  const customerIds = recentOrderDocs.map((order) => order.customer);
  const [stores, customers] = await Promise.all([
    storeIds.length
      ? StoreModel.find({ _id: mongoose.trusted({ $in: storeIds }) }).select({ name: 1 }).lean()
      : Promise.resolve([]),
    customerIds.length
      ? UserModel.find({ _id: mongoose.trusted({ $in: customerIds }) }).select({ name: 1 }).lean()
      : Promise.resolve([]),
  ]);
  const storeNames = new Map(stores.map((store) => [store._id.toString(), store.name]));
  const customerNames = new Map(customers.map((user) => [user._id.toString(), user.name]));

  const overview: AdminOverview = {
    totalCustomers: countRoleStatus("customer"),
    activeCustomers: countRoleStatus("customer", "active"),
    pendingManagers: countRoleStatus("manager", "pending"),
    activeManagers: countRoleStatus("manager", "active"),
    totalManagers: countRoleStatus("manager"),
    totalStores: storeRow?.totalStores ?? 0,
    activeStores: storeRow?.activeStores ?? 0,
    totalCategories: categoryRow?.totalCategories ?? 0,
    activeCategories: categoryRow?.activeCategories ?? 0,
    totalProducts: productFacet?.totalProducts[0]?.count ?? 0,
    activeProducts: productFacet?.activeProducts[0]?.count ?? 0,
    lowStockProducts: productFacet?.lowStockProducts[0]?.count ?? 0,
    outOfStockProducts: productFacet?.outOfStockProducts[0]?.count ?? 0,
    totalOrders: orderFacet?.totalOrders[0]?.count ?? 0,
    pendingOrders: orderFacet?.pendingOrders[0]?.count ?? 0,
    deliveredOrders: orderFacet?.deliveredOrders[0]?.count ?? 0,
    cancelledOrders: orderFacet?.cancelledOrders[0]?.count ?? 0,
    totalRevenue: orderFacet?.totalRevenue[0]?.total ?? 0,
    totalTransactions: transactionRow?.totalTransactions ?? 0,
    successfulTransactions: transactionRow?.successfulTransactions ?? 0,
    recentOrders: recentOrderDocs.map((order) => ({
      id: order._id.toString(),
      orderNumber: order.orderNumber,
      storeName: storeNames.get(order.store.toString()) ?? null,
      customerName: customerNames.get(order.customer.toString()) ?? order.deliveryAddress.name,
      total: order.total,
      status: order.status,
      paymentStatus: order.paymentStatus,
      createdAt: order.createdAt,
    })),
  };

  return { overview };
}

/* -------------------------------------------------------------------------- */
/* Analytics                                                                  */
/* -------------------------------------------------------------------------- */

export interface AdminAnalytics {
  range: { days: number; from: string; to: string };
  salesByDay: Array<{ date: string; revenue: number; orders: number; deliveredOrders: number }>;
  ordersByStatus: Array<{ status: OrderStatus; count: number }>;
  revenueByStore: Array<{ storeId: string; name: string; slug: string; revenue: number; orders: number }>;
  topProducts: Array<{ productId: string; name: string; quantity: number; revenue: number }>;
}

function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function getAdminAnalytics(query: AnalyticsQuery): Promise<{ analytics: AdminAnalytics }> {
  const days = query.days;
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  start.setUTCHours(0, 0, 0, 0);

  const [salesRows, statusRows, storeRows, productRows] = await Promise.all([
    OrderModel.aggregate<{
      _id: string;
      revenue: number;
      orders: number;
      deliveredOrders: number;
    }>([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "UTC" } },
          revenue: {
            $sum: { $cond: [{ $eq: ["$status", "delivered"] }, "$total", 0] },
          },
          orders: { $sum: 1 },
          deliveredOrders: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
        },
      },
    ]),
    OrderModel.aggregate<{ _id: OrderStatus; count: number }>([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    OrderModel.aggregate<{
      _id: Types.ObjectId;
      revenue: number;
      orders: number;
    }>([
      { $match: { status: "delivered" } },
      { $group: { _id: "$store", revenue: { $sum: "$total" }, orders: { $sum: 1 } } },
      { $sort: { revenue: -1, _id: 1 } },
      { $limit: 5 },
    ]),
    OrderModel.aggregate<{
      _id: Types.ObjectId;
      name: string;
      quantity: number;
      revenue: number;
    }>([
      { $match: { status: "delivered" } },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.product",
          name: { $first: "$items.name" },
          quantity: { $sum: "$items.quantity" },
          revenue: { $sum: "$items.lineTotal" },
        },
      },
      { $sort: { revenue: -1, _id: 1 } },
      { $limit: 5 },
    ]),
  ]);

  const salesMap = new Map(salesRows.map((row) => [row._id, row]));
  const salesByDay: AdminAnalytics["salesByDay"] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = new Date(start);
    date.setUTCDate(date.getUTCDate() + offset);
    const key = utcDateKey(date);
    const row = salesMap.get(key);
    salesByDay.push({
      date: key,
      revenue: row?.revenue ?? 0,
      orders: row?.orders ?? 0,
      deliveredOrders: row?.deliveredOrders ?? 0,
    });
  }

  const statusMap = new Map(statusRows.map((row) => [row._id, row.count]));
  const ordersByStatus = ORDER_STATUSES.map((status) => ({
    status,
    count: statusMap.get(status) ?? 0,
  }));

  const storeIds = storeRows.map((row) => row._id);
  const stores = storeIds.length
    ? await StoreModel.find({ _id: mongoose.trusted({ $in: storeIds }) })
        .select({ name: 1, slug: 1 })
        .lean()
    : [];
  const storeMap = new Map(stores.map((store) => [store._id.toString(), store]));
  const revenueByStore = storeRows.map((row) => {
    const store = storeMap.get(row._id.toString());
    return {
      storeId: row._id.toString(),
      name: store?.name ?? "Unknown store",
      slug: store?.slug ?? "",
      revenue: row.revenue,
      orders: row.orders,
    };
  });

  return {
    analytics: {
      range: { days, from: utcDateKey(start), to: utcDateKey(end) },
      salesByDay,
      ordersByStatus,
      revenueByStore,
      topProducts: productRows.map((row) => ({
        productId: row._id.toString(),
        name: row.name,
        quantity: row.quantity,
        revenue: row.revenue,
      })),
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Admin stores                                                               */
/* -------------------------------------------------------------------------- */

export interface AdminStoreManager {
  id: string;
  name: string;
  email: string;
  status: UserStatus;
}

export interface AdminStore {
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
  manager: AdminStoreManager | null;
  productCount: number;
  activeProductCount: number;
  orderCount: number;
  createdAt: Date;
  updatedAt: Date;
}

async function loadStoreCounts(storeIds: Types.ObjectId[]): Promise<{
  products: Map<string, { total: number; active: number }>;
  orders: Map<string, number>;
}> {
  if (storeIds.length === 0) return { products: new Map(), orders: new Map() };

  const [productRows, orderRows] = await Promise.all([
    ProductModel.aggregate<{ _id: string; total: number; active: number }>([
      { $match: { store: mongoose.trusted({ $in: storeIds }) } },
      {
        $group: {
          _id: { $toString: "$store" },
          total: { $sum: 1 },
          active: { $sum: { $cond: ["$isActive", 1, 0] } },
        },
      },
    ]),
    OrderModel.aggregate<{ _id: string; count: number }>([
      { $match: { store: mongoose.trusted({ $in: storeIds }) } },
      { $group: { _id: { $toString: "$store" }, count: { $sum: 1 } } },
    ]),
  ]);

  return {
    products: new Map(productRows.map((row) => [row._id, { total: row.total, active: row.active }])),
    orders: new Map(orderRows.map((row) => [row._id, row.count])),
  };
}

async function loadManagersByIds(
  managerIds: Types.ObjectId[],
): Promise<Map<string, AdminStoreManager>> {
  if (managerIds.length === 0) return new Map();
  const managers = await UserModel.find({ _id: mongoose.trusted({ $in: managerIds }) })
    .select({ name: 1, email: 1, status: 1, role: 1 })
    .lean();
  return new Map(
    managers
      .filter((user) => user.role === "manager")
      .map((user) => [
        user._id.toString(),
        { id: user._id.toString(), name: user.name, email: user.email, status: user.status },
      ]),
  );
}

function presentAdminStore(
  store: Store,
  manager: AdminStoreManager | null,
  counts: { products: { total: number; active: number }; orders: number },
): AdminStore {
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
    manager,
    productCount: counts.products.total,
    activeProductCount: counts.products.active,
    orderCount: counts.orders,
    createdAt: store.createdAt,
    updatedAt: store.updatedAt,
  };
}

async function presentOneStore(store: Store): Promise<AdminStore> {
  const storeId = store._id;
  const managerId = store.manager ?? null;
  const [counts, managers] = await Promise.all([
    loadStoreCounts([storeId]),
    managerId ? loadManagersByIds([managerId]) : Promise.resolve(new Map()),
  ]);
  const key = storeId.toString();
  return presentAdminStore(store, managerId ? (managers.get(managerId.toString()) ?? null) : null, {
    products: counts.products.get(key) ?? { total: 0, active: 0 },
    orders: counts.orders.get(key) ?? 0,
  });
}

export interface AdminStoreListResult {
  stores: AdminStore[];
  meta: PaginationMeta;
}

export async function listAdminStores(query: ListAdminStoresQuery): Promise<AdminStoreListResult> {
  const filter: Record<string, unknown> = {};
  if (query.status === "active") filter.isActive = true;
  if (query.status === "inactive") filter.isActive = false;
  if (query.search) {
    const pattern = new RegExp(escapeRegExp(query.search), "i");
    filter.$or = [{ name: pattern }, { slug: pattern }, { address: pattern }];
  }

  const skip = (query.page - 1) * query.limit;
  const [docs, total] = await Promise.all([
    StoreModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    StoreModel.countDocuments(filter),
  ]);

  const ids = docs.map((store) => store._id);
  const managerIds = docs
    .map((store) => store.manager)
    .filter((id): id is Types.ObjectId => Boolean(id));
  const [counts, managers] = await Promise.all([
    loadStoreCounts(ids),
    loadManagersByIds(managerIds),
  ]);

  const stores = docs.map((store) => {
    const key = store._id.toString();
    const managerId = store.manager?.toString();
    return presentAdminStore(
      store,
      managerId ? (managers.get(managerId) ?? null) : null,
      {
        products: counts.products.get(key) ?? { total: 0, active: 0 },
        orders: counts.orders.get(key) ?? 0,
      },
    );
  });

  return {
    stores,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getAdminStore(id: string): Promise<{ store: AdminStore }> {
  const objectId = toObjectId(id);
  const store = objectId ? await StoreModel.findById(objectId).lean() : null;
  if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found.");
  return { store: await presentOneStore(store) };
}

async function requireAssignableManager(
  managerId: string,
  currentStoreId?: Types.ObjectId,
): Promise<Types.ObjectId> {
  const objectId = toObjectId(managerId);
  const manager = objectId ? await UserModel.findById(objectId).lean() : null;
  if (!manager || manager.role !== "manager") {
    throw new AppError(404, "MANAGER_NOT_FOUND", "Manager not found.");
  }
  if (manager.status !== "active") {
    throw new AppError(409, "MANAGER_NOT_ACTIVE", "Only active managers can be assigned to a store.");
  }
  const conflictFilter: Record<string, unknown> = { manager: manager._id };
  if (currentStoreId) {
    conflictFilter._id = mongoose.trusted({ $ne: currentStoreId });
  }
  const conflict = await StoreModel.exists(conflictFilter);
  if (conflict) {
    throw new AppError(409, "MANAGER_ALREADY_ASSIGNED", "This manager is already assigned to another store.");
  }
  return manager._id;
}

async function ensureSlugAvailable(
  slug: string,
  excludeId?: Types.ObjectId,
): Promise<void> {
  const filter: Record<string, unknown> = { slug };
  if (excludeId) filter._id = mongoose.trusted({ $ne: excludeId });
  if (await StoreModel.exists(filter)) {
    throw new AppError(409, "SLUG_TAKEN", "A store with this slug already exists.");
  }
}

export async function createAdminStore(input: CreateAdminStoreInput): Promise<{ store: AdminStore }> {
  await ensureSlugAvailable(input.slug);
  const managerId = input.managerId ? await requireAssignableManager(input.managerId) : null;

  try {
    const created = await StoreModel.create({
      name: input.name,
      slug: input.slug,
      description: input.description ?? null,
      logoUrl: input.logoUrl ?? null,
      coverUrl: input.coverUrl ?? null,
      address: input.address,
      phone: input.phone,
      openingHours: input.openingHours ?? null,
      isActive: input.isActive,
      manager: managerId,
    });
    return { store: await presentOneStore(created.toObject()) };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(409, "SLUG_TAKEN", "A store with this slug or manager already exists.");
    }
    throw error;
  }
}

export async function updateAdminStore(
  id: string,
  input: UpdateAdminStoreInput,
): Promise<{ store: AdminStore }> {
  const objectId = toObjectId(id);
  const store = objectId ? await StoreModel.findById(objectId) : null;
  if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found.");

  if (input.slug !== undefined && input.slug !== store.slug) {
    await ensureSlugAvailable(input.slug, store._id);
    store.slug = input.slug;
  }
  if (input.managerId !== undefined) {
    if (input.managerId === null) {
      store.manager = null;
    } else if (store.manager?.toString() !== input.managerId) {
      store.manager = await requireAssignableManager(input.managerId, store._id);
    }
  }

  if (input.name !== undefined) store.name = input.name;
  if (input.description !== undefined) store.description = input.description;
  if (input.logoUrl !== undefined) store.logoUrl = input.logoUrl;
  if (input.coverUrl !== undefined) store.coverUrl = input.coverUrl;
  if (input.address !== undefined) store.address = input.address;
  if (input.phone !== undefined) store.phone = input.phone;
  if (input.openingHours !== undefined) store.openingHours = input.openingHours;
  if (input.isActive !== undefined) store.isActive = input.isActive;

  try {
    await store.save();
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const field = (error as { keyPattern?: Record<string, unknown> }).keyPattern;
      if (field && "manager" in field) {
        throw new AppError(409, "MANAGER_ALREADY_ASSIGNED", "This manager is already assigned to another store.");
      }
      throw new AppError(409, "SLUG_TAKEN", "A store with this slug already exists.");
    }
    throw error;
  }

  return { store: await presentOneStore(store.toObject()) };
}

export async function deleteAdminStore(
  id: string,
): Promise<{ deleted: true; storeId: string }> {
  const objectId = toObjectId(id);
  const store = objectId ? await StoreModel.findById(objectId).lean() : null;
  if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found.");

  const [productCount, orderCount] = await Promise.all([
    ProductModel.countDocuments({ store: store._id }),
    OrderModel.countDocuments({ store: store._id }),
  ]);
  if (productCount > 0 || orderCount > 0) {
    throw new AppError(
      409,
      "STORE_HAS_DEPENDENCIES",
      "This store still has products or orders. Remove or reassign them before deleting the store.",
      { productCount, orderCount },
    );
  }

  await StoreModel.deleteOne({ _id: store._id });
  return { deleted: true, storeId: store._id.toString() };
}

/* -------------------------------------------------------------------------- */
/* Admin categories                                                           */
/* -------------------------------------------------------------------------- */

export interface AdminCategory {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  icon: string | null;
  isActive: boolean;
  sortOrder: number;
  productCount: number;
  createdAt: Date;
  updatedAt: Date;
}

async function loadCategoryProductCounts(): Promise<Map<string, number>> {
  const rows = await ProductModel.aggregate<{ _id: string; count: number }>([
    { $group: { _id: { $toString: "$category" }, count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [row._id, row.count]));
}

function presentAdminCategory(category: Category, productCount: number): AdminCategory {
  return {
    id: category._id.toString(),
    name: category.name,
    slug: category.slug,
    description: category.description ?? null,
    imageUrl: category.imageUrl ?? null,
    icon: category.icon ?? null,
    isActive: category.isActive,
    sortOrder: category.sortOrder,
    productCount,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
  };
}

export async function listAdminCategories(): Promise<{ categories: AdminCategory[] }> {
  const [categories, counts] = await Promise.all([
    CategoryModel.find().sort({ sortOrder: 1, name: 1, _id: 1 }).lean(),
    loadCategoryProductCounts(),
  ]);
  return {
    categories: categories.map((category) =>
      presentAdminCategory(category, counts.get(category._id.toString()) ?? 0),
    ),
  };
}

export async function getAdminCategory(id: string): Promise<{ category: AdminCategory }> {
  const objectId = toObjectId(id);
  const category = objectId ? await CategoryModel.findById(objectId).lean() : null;
  if (!category) throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found.");
  const productCount = await ProductModel.countDocuments({ category: category._id });
  return { category: presentAdminCategory(category, productCount) };
}

async function ensureCategorySlugAvailable(
  slug: string,
  excludeId?: Types.ObjectId,
): Promise<void> {
  const filter: Record<string, unknown> = { slug };
  if (excludeId) filter._id = mongoose.trusted({ $ne: excludeId });
  if (await CategoryModel.exists(filter)) {
    throw new AppError(409, "SLUG_TAKEN", "A category with this slug already exists.");
  }
}

export async function createAdminCategory(
  input: CreateAdminCategoryInput,
): Promise<{ category: AdminCategory }> {
  await ensureCategorySlugAvailable(input.slug);
  try {
    const created = await CategoryModel.create({
      name: input.name,
      slug: input.slug,
      description: input.description ?? null,
      imageUrl: input.imageUrl ?? null,
      icon: input.icon ?? null,
      isActive: input.isActive,
      sortOrder: input.sortOrder,
    });
    return { category: presentAdminCategory(created.toObject(), 0) };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(409, "SLUG_TAKEN", "A category with this slug already exists.");
    }
    throw error;
  }
}

export async function updateAdminCategory(
  id: string,
  input: UpdateAdminCategoryInput,
): Promise<{ category: AdminCategory }> {
  const objectId = toObjectId(id);
  const category = objectId ? await CategoryModel.findById(objectId) : null;
  if (!category) throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found.");

  if (input.slug !== undefined && input.slug !== category.slug) {
    await ensureCategorySlugAvailable(input.slug, category._id);
    category.slug = input.slug;
  }
  if (input.name !== undefined) category.name = input.name;
  if (input.description !== undefined) category.description = input.description;
  if (input.imageUrl !== undefined) category.imageUrl = input.imageUrl;
  if (input.icon !== undefined) category.icon = input.icon;
  if (input.isActive !== undefined) category.isActive = input.isActive;
  if (input.sortOrder !== undefined) category.sortOrder = input.sortOrder;

  try {
    await category.save();
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(409, "SLUG_TAKEN", "A category with this slug already exists.");
    }
    throw error;
  }

  const productCount = await ProductModel.countDocuments({ category: category._id });
  return { category: presentAdminCategory(category.toObject(), productCount) };
}

export async function deleteAdminCategory(
  id: string,
): Promise<{ deleted: true; categoryId: string }> {
  const objectId = toObjectId(id);
  const category = objectId ? await CategoryModel.findById(objectId).lean() : null;
  if (!category) throw new AppError(404, "CATEGORY_NOT_FOUND", "Category not found.");

  const productCount = await ProductModel.countDocuments({ category: category._id });
  if (productCount > 0) {
    throw new AppError(
      409,
      "CATEGORY_HAS_PRODUCTS",
      "This category still has products. Move or remove them before deleting the category.",
      { productCount },
    );
  }

  await CategoryModel.deleteOne({ _id: category._id });
  return { deleted: true, categoryId: category._id.toString() };
}

/* -------------------------------------------------------------------------- */
/* Admin transactions                                                         */
/* -------------------------------------------------------------------------- */

export interface AdminTransaction {
  id: string;
  transactionId: string;
  paymentNumber: string | null;
  checkoutGroup: string;
  orderNumbers: string[];
  customer: { id: string; name: string; email: string };
  amount: number;
  method: PaymentMethod;
  status: TransactionStatus;
  providerStatus: string | null;
  occurredAt: Date;
  createdAt: Date;
}

export interface AdminTransactionListResult {
  transactions: AdminTransaction[];
  meta: PaginationMeta;
}

export async function listAdminTransactions(
  query: ListAdminTransactionsQuery,
): Promise<AdminTransactionListResult> {
  const filter: Record<string, unknown> = {};
  if (query.status !== "all") filter.status = query.status;
  if (query.method !== "all") filter.method = query.method;

  if (query.search) {
    const pattern = new RegExp(escapeRegExp(query.search), "i");
    const matchingUsers = await UserModel.find({
      $or: [{ name: pattern }, { email: pattern }],
    })
      .select({ _id: 1 })
      .limit(200)
      .lean();

    const or: Array<Record<string, unknown>> = [
      { transactionId: pattern },
      { orderNumbers: pattern },
      { checkoutGroup: pattern },
      { providerStatus: pattern },
    ];
    if (matchingUsers.length > 0) {
      or.push({ customer: mongoose.trusted({ $in: matchingUsers.map((user) => user._id) }) });
    }
    filter.$or = or;
  }

  const skip = (query.page - 1) * query.limit;
  const [docs, total] = await Promise.all([
    TransactionModel.find(filter)
      .sort({ occurredAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    TransactionModel.countDocuments(filter),
  ]);

  const customerIds = docs.map((doc) => doc.customer);
  const paymentIds = docs.map((doc) => doc.payment);
  const [customers, payments] = await Promise.all([
    customerIds.length
      ? UserModel.find({ _id: mongoose.trusted({ $in: customerIds }) })
          .select({ name: 1, email: 1 })
          .lean()
      : Promise.resolve([]),
    paymentIds.length
      ? PaymentModel.find({ _id: mongoose.trusted({ $in: paymentIds }) })
          .select({ paymentNumber: 1 })
          .lean()
      : Promise.resolve([]),
  ]);
  const customerMap = new Map(customers.map((user) => [user._id.toString(), user]));
  const paymentMap = new Map(payments.map((payment) => [payment._id.toString(), payment.paymentNumber]));

  return {
    transactions: docs.map((doc) => {
      const customer = customerMap.get(doc.customer.toString());
      return {
        id: doc._id.toString(),
        transactionId: doc.transactionId,
        paymentNumber: paymentMap.get(doc.payment.toString()) ?? null,
        checkoutGroup: doc.checkoutGroup,
        orderNumbers: doc.orderNumbers ?? [],
        customer: {
          id: doc.customer.toString(),
          name: customer?.name ?? "Unknown customer",
          email: customer?.email ?? "",
        },
        amount: doc.amount,
        method: doc.method,
        status: doc.status,
        providerStatus: doc.providerStatus ?? null,
        occurredAt: doc.occurredAt,
        createdAt: doc.createdAt,
      };
    }),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

