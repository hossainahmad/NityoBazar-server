import { Types, type ClientSession } from "mongoose";

import { ProductModel } from "../products/product.model.js";

export interface RestockItem {
  product: Types.ObjectId | string;
  quantity: number;
}

/** Restores product stock in bulk; callers must ensure this runs once per order. */
export async function restoreStockForItems(
  items: RestockItem[],
  session?: ClientSession | null,
): Promise<void> {
  const totals = new Map<string, number>();

  for (const item of items) {
    const productId = item.product.toString();
    totals.set(productId, (totals.get(productId) ?? 0) + item.quantity);
  }

  if (totals.size === 0) return;

  const operations = [...totals.entries()]
    .filter(([productId]) => Types.ObjectId.isValid(productId))
    .map(([productId, quantity]) => ({
      updateOne: {
        filter: { _id: new Types.ObjectId(productId) },
        update: { $inc: { stock: quantity } },
      },
    }));

  if (operations.length > 0) {
    await ProductModel.bulkWrite(operations, session ? { session } : {});
  }
}
