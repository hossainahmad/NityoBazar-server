import type { HydratedDocument, Types } from "mongoose";

import { CategoryModel, type Category } from "../../src/modules/categories/category.model.js";
import { ProductModel, type Product } from "../../src/modules/products/product.model.js";
import { StoreModel, type Store } from "../../src/modules/stores/store.model.js";

export const SAMPLE_IMAGE = "https://images.unsplash.com/photo-1566385101042-1a0aa0c1268c?w=900&q=75";

export interface CategoryFactoryInput {
  slug: string;
  name?: string;
  description?: string | null;
  imageUrl?: string | null;
  icon?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}

/** Inserts a category document directly (bypasses HTTP; validation still runs). */
export async function createCategory(
  input: CategoryFactoryInput,
): Promise<HydratedDocument<Category>> {
  return CategoryModel.create({
    name: input.name ?? `Category ${input.slug}`,
    slug: input.slug,
    description: input.description ?? null,
    imageUrl: input.imageUrl ?? null,
    icon: input.icon ?? null,
    isActive: input.isActive ?? true,
    sortOrder: input.sortOrder ?? 0,
  });
}

export interface StoreFactoryInput {
  slug: string;
  name?: string;
  description?: string | null;
  logoUrl?: string | null;
  coverUrl?: string | null;
  address?: string;
  phone?: string;
  openingHours?: string | null;
  isActive?: boolean;
  manager?: Types.ObjectId | string;
}

/** Inserts a store document directly (bypasses HTTP; validation still runs). */
export async function createStore(input: StoreFactoryInput): Promise<HydratedDocument<Store>> {
  return StoreModel.create({
    name: input.name ?? `Store ${input.slug}`,
    slug: input.slug,
    description: input.description ?? null,
    logoUrl: input.logoUrl ?? null,
    coverUrl: input.coverUrl ?? null,
    address: input.address ?? "House 1, Road 2, Dhanmondi, Dhaka 1209",
    phone: input.phone ?? "+880 1711-000000",
    openingHours: input.openingHours ?? "Daily · 8:00 AM – 10:00 PM",
    isActive: input.isActive ?? true,
    manager: input.manager ?? null,
  });
}

export interface ProductFactoryInput {
  slug: string;
  store: Types.ObjectId | string;
  category: Types.ObjectId | string;
  name?: string;
  description?: string;
  images?: string[];
  unit?: string;
  regularPrice?: number;
  discountedPrice?: number | null;
  stock?: number;
  lowStockThreshold?: number;
  isActive?: boolean;
  /** Explicit creation time (timestamps are otherwise "now"). */
  createdAt?: Date;
}

/** Inserts a product document directly (bypasses HTTP; validation still runs). */
export async function createProduct(
  input: ProductFactoryInput,
): Promise<HydratedDocument<Product>> {
  const created = await ProductModel.create({
    store: input.store,
    category: input.category,
    name: input.name ?? `Product ${input.slug}`,
    slug: input.slug,
    description: input.description ?? "A descriptive demo product description for tests.",
    images: input.images ?? [SAMPLE_IMAGE],
    unit: input.unit ?? "1 kg",
    regularPrice: input.regularPrice ?? 10000,
    discountedPrice: input.discountedPrice ?? null,
    stock: input.stock ?? 10,
    lowStockThreshold: input.lowStockThreshold ?? 5,
    isActive: input.isActive ?? true,
  });

  if (input.createdAt) {
    // Mongoose marks createdAt immutable, so bypass it with the raw driver.
    await ProductModel.collection.updateOne(
      { _id: created._id },
      { $set: { createdAt: input.createdAt, updatedAt: input.createdAt } },
    );
    created.createdAt = input.createdAt;
    created.updatedAt = input.createdAt;
  }

  return created;
}
