import type { DeliveryAddress, Order, OrderPaymentStatus, OrderStatus } from "./order.model.js";

export interface PublicOrderStore {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  address: string | null;
  phone: string | null;
}

export interface PublicOrderItem {
  productId: string;
  name: string;
  image: string | null;
  unit: string;
  regularPrice: number;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface PublicOrderStatusEvent {
  status: OrderStatus;
  at: Date;
  by: string | null;
  note: string | null;
}

export interface PublicOrder {
  id: string;
  orderNumber: string;
  checkoutGroup: string;
  store: PublicOrderStore | null;
  items: PublicOrderItem[];
  subtotal: number;
  discountTotal: number;
  deliveryCharge: number;
  total: number;
  deliveryAddress: DeliveryAddress;
  paymentMethod: Order["paymentMethod"];
  paymentStatus: OrderPaymentStatus;
  status: OrderStatus;
  statusHistory: PublicOrderStatusEvent[];
  cancelledBy: string | null;
  cancelReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

type OrderSource = Pick<
  Order,
  | "_id"
  | "orderNumber"
  | "checkoutGroup"
  | "items"
  | "subtotal"
  | "discountTotal"
  | "deliveryCharge"
  | "total"
  | "deliveryAddress"
  | "paymentMethod"
  | "paymentStatus"
  | "status"
  | "statusHistory"
  | "cancelledBy"
  | "cancelReason"
  | "createdAt"
  | "updatedAt"
>;

export function toPublicOrder(
  order: OrderSource,
  store: PublicOrderStore | null = null,
): PublicOrder {
  return {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    checkoutGroup: order.checkoutGroup,
    store,
    items: order.items.map((item) => ({
      productId: item.product.toString(),
      name: item.name,
      image: item.image ?? null,
      unit: item.unit,
      regularPrice: item.regularPrice,
      unitPrice: item.unitPrice,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    })),
    subtotal: order.subtotal,
    discountTotal: order.discountTotal,
    deliveryCharge: order.deliveryCharge,
    total: order.total,
    deliveryAddress: {
      name: order.deliveryAddress.name,
      phone: order.deliveryAddress.phone,
      address: order.deliveryAddress.address,
      ...(order.deliveryAddress.city !== undefined && order.deliveryAddress.city !== null
        ? { city: order.deliveryAddress.city }
        : {}),
      ...(order.deliveryAddress.note !== undefined && order.deliveryAddress.note !== null
        ? { note: order.deliveryAddress.note }
        : {}),
    },
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    status: order.status,
    statusHistory: (order.statusHistory ?? []).map((event) => ({
      status: event.status,
      at: event.at,
      by: event.by ? event.by.toString() : null,
      note: event.note ?? null,
    })),
    cancelledBy: order.cancelledBy ? order.cancelledBy.toString() : null,
    cancelReason: order.cancelReason ?? null,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
