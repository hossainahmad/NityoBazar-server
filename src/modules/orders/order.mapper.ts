import mongoose, { type Types } from "mongoose";

import { StoreModel } from "../stores/store.model.js";
import { toPublicOrder, type PublicOrder, type PublicOrderStore } from "./order.presenter.js";

type StoreId = Types.ObjectId | string | { toString(): string };

export async function loadStoreSummaries(
  storeIds: StoreId[],
): Promise<Map<string, PublicOrderStore>> {
  const uniqueIds = [...new Set(storeIds.map((id) => id.toString()))];
  if (uniqueIds.length === 0) return new Map();

  const stores = await StoreModel.find({ _id: mongoose.trusted({ $in: uniqueIds }) })
    .select({ name: 1, slug: 1, logoUrl: 1, address: 1, phone: 1 })
    .lean();

  return new Map(
    stores.map((store) => [
      store._id.toString(),
      {
        id: store._id.toString(),
        name: store.name,
        slug: store.slug,
        logoUrl: store.logoUrl ?? null,
        address: store.address ?? null,
        phone: store.phone ?? null,
      },
    ]),
  );
}

type PresentableOrder = Parameters<typeof toPublicOrder>[0] & {
  store: Types.ObjectId | string | { toString(): string };
};

export async function presentOrders(orders: PresentableOrder[]): Promise<PublicOrder[]> {
  const storeMap = await loadStoreSummaries(orders.map((order) => order.store));
  return orders.map((order) =>
    toPublicOrder(order, storeMap.get(order.store.toString()) ?? null),
  );
}

export function presentOrderWithMap(
  order: PresentableOrder,
  storeMap: Map<string, PublicOrderStore>,
): PublicOrder {
  return toPublicOrder(order, storeMap.get(order.store.toString()) ?? null);
}
