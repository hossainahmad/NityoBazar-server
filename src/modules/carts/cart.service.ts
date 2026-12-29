import mongoose, { Types, type ClientSession } from "mongoose";

import { env } from "../../config/env.js";
import { AppError } from "../../lib/app-error.js";
import { CategoryModel } from "../categories/category.model.js";
import { ProductModel } from "../products/product.model.js";
import { StoreModel } from "../stores/store.model.js";
import {
  CartModel,
  MAX_CART_ITEM_QUANTITY,
  type Cart,
  type CartItem,
} from "./cart.model.js";

export interface CartProductSummary {
  id: string;
  name: string;
  slug: string;
  image: string | null;
  unit: string;
  regularPrice: number;
  discountedPrice: number | null;
  effectivePrice: number;
  discountPercent: number;
  stock: number;
  inStock: boolean;
  isActive: boolean;
}

export interface CartStoreSummary {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  address: string | null;
  phone: string | null;
  isActive: boolean;
}

export interface ResolvedCartItem {
  productId: string;
  product: CartProductSummary | null;
  quantity: number;
  available: boolean;
  reason: string | null;
  lineSubtotal: number;
  lineDiscount: number;
  lineTotal: number;
}

export interface CartGroupSummary {
  itemCount: number;
  subtotal: number;
  discountTotal: number;
  deliveryCharge: number;
  total: number;
  freeDeliveryApplied: boolean;
}

export interface ResolvedCartGroup {
  store: CartStoreSummary | null;
  items: ResolvedCartItem[];
  summary: CartGroupSummary;
}

export interface CartSummary {
  itemCount: number;
  subtotal: number;
  discountTotal: number;
  deliveryCharge: number;
  total: number;
  unavailableCount: number;
  deliveryFee: number;
  freeDeliveryThreshold: number;
}

export interface ResolvedCart {
  items: ResolvedCartItem[];
  groups: ResolvedCartGroup[];
  summary: CartSummary;
}

export function effectivePriceOf(product: {
  regularPrice: number;
  discountedPrice?: number | null;
}): { unitPrice: number; hasDiscount: boolean; discountPercent: number } {
  const discounted = product.discountedPrice;
  const hasDiscount =
    typeof discounted === "number" &&
    Number.isFinite(discounted) &&
    product.regularPrice > 0 &&
    discounted >= 0 &&
    discounted < product.regularPrice;

  if (!hasDiscount || discounted === null || discounted === undefined) {
    return { unitPrice: product.regularPrice, hasDiscount: false, discountPercent: 0 };
  }

  const discountPercent = Math.round(
    ((product.regularPrice - discounted) / product.regularPrice) * 100,
  );

  return { unitPrice: discounted, hasDiscount: true, discountPercent };
}

function withSession<T extends { session(session: ClientSession): T }>(
  query: T,
  session?: ClientSession | null,
): T {
  return session ? query.session(session) : query;
}

/**
 * Resolves cart lines against live product/store/category documents. Prices,
 * stock and store availability are never cached in the cart itself.
 */
export async function resolveCartItems(
  cartItems: CartItem[],
  session?: ClientSession | null,
): Promise<ResolvedCart> {
  const productIds = [...new Set(cartItems.map((item) => item.product.toString()))].map(
    (id) => new Types.ObjectId(id),
  );

  const products =
    productIds.length > 0
      ? await withSession(
          ProductModel.find({ _id: mongoose.trusted({ $in: productIds }) }),
          session,
        ).lean()
      : [];

  const storeIds = [
    ...new Map(products.map((product) => [product.store.toString(), product.store])).values(),
  ];
  const categoryIds = [
    ...new Map(
      products.map((product) => [product.category.toString(), product.category]),
    ).values(),
  ];

  const [stores, categories] = await Promise.all([
    storeIds.length > 0
      ? withSession(
          StoreModel.find({ _id: mongoose.trusted({ $in: storeIds }) }),
          session,
        ).lean()
      : Promise.resolve([]),
    categoryIds.length > 0
      ? withSession(
          CategoryModel.find({ _id: mongoose.trusted({ $in: categoryIds }) }),
          session,
        ).lean()
      : Promise.resolve([]),
  ]);

  const productMap = new Map(products.map((product) => [product._id.toString(), product]));
  const storeMap = new Map(stores.map((store) => [store._id.toString(), store]));
  const categoryMap = new Map(categories.map((category) => [category._id.toString(), category]));

  const groupMap = new Map<string, ResolvedCartGroup>();
  const resolvedItems: ResolvedCartItem[] = [];

  for (const item of cartItems) {
    const productId = item.product.toString();
    const product = productMap.get(productId) ?? null;
    const store = product ? storeMap.get(product.store.toString()) ?? null : null;
    const category = product ? categoryMap.get(product.category.toString()) ?? null : null;

    let reason: string | null = null;
    if (!product) {
      reason = "This product is no longer available.";
    } else if (!store || !store.isActive) {
      reason = "This store is not currently accepting orders.";
    } else if (!category || !category.isActive || !product.isActive) {
      reason = "This product is no longer available.";
    } else if (product.stock <= 0) {
      reason = "This product is out of stock.";
    } else if (product.stock < item.quantity) {
      reason = `Only ${product.stock} left in stock.`;
    }

    const available = reason === null;
    const price = product ? effectivePriceOf(product) : null;
    const lineSubtotal = product ? product.regularPrice * item.quantity : 0;
    const lineDiscount =
      product && price ? (product.regularPrice - price.unitPrice) * item.quantity : 0;
    const lineTotal = product && price ? price.unitPrice * item.quantity : 0;

    const resolvedItem: ResolvedCartItem = {
      productId,
      product: product
        ? {
            id: product._id.toString(),
            name: product.name,
            slug: product.slug,
            image: product.images[0] ?? null,
            unit: product.unit,
            regularPrice: product.regularPrice,
            discountedPrice: price?.hasDiscount ? price.unitPrice : null,
            effectivePrice: price?.unitPrice ?? product.regularPrice,
            discountPercent: price?.discountPercent ?? 0,
            stock: product.stock,
            inStock: product.stock > 0,
            isActive: product.isActive,
          }
        : null,
      quantity: item.quantity,
      available,
      reason,
      lineSubtotal,
      lineDiscount,
      lineTotal,
    };

    resolvedItems.push(resolvedItem);

    const groupKey = store ? store._id.toString() : "__unavailable__";
    let group = groupMap.get(groupKey);
    if (!group) {
      group = {
        store: store
          ? {
              id: store._id.toString(),
              name: store.name,
              slug: store.slug,
              logoUrl: store.logoUrl ?? null,
              address: store.address ?? null,
              phone: store.phone ?? null,
              isActive: store.isActive,
            }
          : null,
        items: [],
        summary: {
          itemCount: 0,
          subtotal: 0,
          discountTotal: 0,
          deliveryCharge: 0,
          total: 0,
          freeDeliveryApplied: false,
        },
      };
      groupMap.set(groupKey, group);
    }

    group.items.push(resolvedItem);
  }

  // Named stores first (deterministic name order); dangling/unknown items last.
  const groups = [...groupMap.values()].sort((left, right) => {
    if (!left.store && !right.store) return 0;
    if (!left.store) return 1;
    if (!right.store) return -1;
    return left.store.name.localeCompare(right.store.name) || left.store.id.localeCompare(right.store.id);
  });

  const summary: CartSummary = {
    itemCount: resolvedItems.reduce((total, item) => total + item.quantity, 0),
    subtotal: 0,
    discountTotal: 0,
    deliveryCharge: 0,
    total: 0,
    unavailableCount: resolvedItems.filter((item) => !item.available).length,
    deliveryFee: env.DELIVERY_FEE_POISHA,
    freeDeliveryThreshold: env.FREE_DELIVERY_THRESHOLD_POISHA,
  };

  for (const group of groups) {
    let itemCount = 0;
    let subtotal = 0;
    let discountTotal = 0;
    let hasAvailableItem = false;

    for (const item of group.items) {
      itemCount += item.quantity;
      if (!item.available) continue;
      hasAvailableItem = true;
      subtotal += item.lineSubtotal;
      discountTotal += item.lineDiscount;
    }

    const freeDeliveryApplied =
      hasAvailableItem && subtotal >= env.FREE_DELIVERY_THRESHOLD_POISHA;
    const deliveryCharge = !hasAvailableItem
      ? 0
      : freeDeliveryApplied
        ? 0
        : env.DELIVERY_FEE_POISHA;

    group.summary = {
      itemCount,
      subtotal,
      discountTotal,
      deliveryCharge,
      total: subtotal - discountTotal + deliveryCharge,
      freeDeliveryApplied,
    };

    summary.subtotal += subtotal;
    summary.discountTotal += discountTotal;
    summary.deliveryCharge += deliveryCharge;
  }

  summary.total = summary.subtotal - summary.discountTotal + summary.deliveryCharge;

  return { items: resolvedItems, groups, summary };
}

async function loadCartItems(
  userId: string,
  session?: ClientSession | null,
): Promise<CartItem[]> {
  const cart = await withSession(CartModel.findOne({ user: userId }), session).lean();
  return cart?.items ?? [];
}

export async function getCart(userId: string): Promise<ResolvedCart> {
  return resolveCartItems(await loadCartItems(userId));
}

export interface PurchasableProduct {
  productId: string;
  name: string;
  stock: number;
  isActive: boolean;
  storeIsActive: boolean;
  categoryIsActive: boolean;
}

async function loadPurchasableProduct(productId: string): Promise<PurchasableProduct> {
  if (!Types.ObjectId.isValid(productId)) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  const product = await ProductModel.findById(productId).lean();
  if (!product) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  const [store, category] = await Promise.all([
    StoreModel.findById(product.store).lean(),
    CategoryModel.findById(product.category).lean(),
  ]);

  if (!product.isActive || !store?.isActive || !category?.isActive) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  }

  return {
    productId: product._id.toString(),
    name: product.name,
    stock: product.stock,
    isActive: product.isActive,
    storeIsActive: Boolean(store.isActive),
    categoryIsActive: Boolean(category.isActive),
  };
}

function assertQuantityPurchasable(product: PurchasableProduct, quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new AppError(422, "VALIDATION_ERROR", "Quantity must be at least 1.");
  }
  if (quantity > MAX_CART_ITEM_QUANTITY) {
    throw new AppError(
      409,
      "CART_QUANTITY_LIMIT",
      `You can add at most ${MAX_CART_ITEM_QUANTITY} units of a product.`,
    );
  }
  if (product.stock <= 0 || quantity > product.stock) {
    throw new AppError(
      409,
      "INSUFFICIENT_STOCK",
      product.stock <= 0
        ? `${product.name} is out of stock.`
        : `Only ${product.stock} of ${product.name} available.`,
      { productId: product.productId, availableQuantity: Math.max(0, product.stock) },
    );
  }
}

async function loadOrCreateCart(userId: string): Promise<Cart & { _id: Types.ObjectId }> {
  const existing = await CartModel.findOne({ user: userId });
  if (existing) return existing as Cart & { _id: Types.ObjectId };
  try {
    return (await CartModel.create({ user: userId, items: [] })) as Cart & {
      _id: Types.ObjectId;
    };
  } catch (error) {
    if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000) {
      const raced = await CartModel.findOne({ user: userId });
      if (raced) return raced as Cart & { _id: Types.ObjectId };
    }
    throw error;
  }
}

export async function addCartItem(
  userId: string,
  productId: string,
  quantity: number,
): Promise<ResolvedCart> {
  const product = await loadPurchasableProduct(productId);
  const cart = await loadOrCreateCart(userId);
  const existing = cart.items.find((item) => item.product.toString() === product.productId);
  const nextQuantity = (existing?.quantity ?? 0) + quantity;

  assertQuantityPurchasable(product, nextQuantity);

  if (existing) {
    existing.quantity = nextQuantity;
  } else {
    cart.items.push({ product: new Types.ObjectId(product.productId), quantity });
  }

  await CartModel.updateOne(
    { _id: cart._id },
    { $set: { items: cart.items } },
    { runValidators: true },
  );

  return getCart(userId);
}

export async function updateCartItem(
  userId: string,
  productId: string,
  quantity: number,
): Promise<ResolvedCart> {
  const cart = await CartModel.findOne({ user: userId });
  const item = cart?.items.find((entry) => entry.product.toString() === productId);
  if (!cart || !item) {
    throw new AppError(404, "CART_ITEM_NOT_FOUND", "This item is no longer in your cart.");
  }

  const product = await loadPurchasableProduct(productId);
  assertQuantityPurchasable(product, quantity);
  item.quantity = quantity;
  await CartModel.updateOne(
    { _id: cart._id },
    { $set: { items: cart.items } },
    { runValidators: true },
  );

  return getCart(userId);
}

export async function removeCartItem(
  userId: string,
  productId: string,
): Promise<ResolvedCart> {
  const cart = await CartModel.findOne({ user: userId });
  if (!cart) return getCart(userId);

  const remaining = cart.items.filter((entry) => entry.product.toString() !== productId);
  if (remaining.length !== cart.items.length) {
    await CartModel.updateOne({ _id: cart._id }, { $set: { items: remaining } });
  }
  return getCart(userId);
}

export async function clearCart(userId: string): Promise<ResolvedCart> {
  await CartModel.updateOne({ user: userId }, { $set: { items: [] } });
  return getCart(userId);
}
