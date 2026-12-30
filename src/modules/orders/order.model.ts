import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "processing",
  "ready_for_delivery",
  "out_for_delivery",
  "delivered",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_METHODS = ["cod", "sslcommerz", "stripe"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const ORDER_PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "failed",
  "refund_pending",
  "refunded",
] as const;
export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

/** Immutable snapshot of a purchased line so history survives price/product edits. */
export interface OrderItem {
  product: Types.ObjectId;
  name: string;
  image?: string | null;
  unit: string;
  regularPrice: number;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface OrderStatusEvent {
  status: OrderStatus;
  at: Date;
  /** User who performed the transition (manager, admin, customer or system). */
  by?: Types.ObjectId | null;
  note?: string | null;
}

export interface DeliveryAddress {
  name: string;
  phone: string;
  address: string;
  city?: string | null;
  note?: string | null;
}

/**
 * One order per store. A multi-store checkout creates several orders that
 * share a `checkoutGroup` (UUID) and settle through a single Payment.
 * All money values are integer poisha.
 */
export interface Order {
  _id: Types.ObjectId;
  orderNumber: string;
  checkoutGroup: string;
  customer: Types.ObjectId;
  store: Types.ObjectId;
  items: OrderItem[];
  subtotal: number;
  discountTotal: number;
  deliveryCharge: number;
  total: number;
  deliveryAddress: DeliveryAddress;
  paymentMethod: PaymentMethod;
  paymentStatus: OrderPaymentStatus;
  status: OrderStatus;
  statusHistory: OrderStatusEvent[];
  cancelledBy?: Types.ObjectId | null;
  cancelReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const MAX_AMOUNT_POISHA = 1_000_000_000; // ৳10,000,000

const moneyField = (label: string) => ({
  type: Number,
  required: true,
  min: [0, `${label} cannot be negative.`] as [number, string],
  max: [MAX_AMOUNT_POISHA, `${label} is too large.`] as [number, string],
  validate: { validator: Number.isInteger, message: `${label} must be an integer number of poisha.` },
});

const orderItemSchema = new Schema<OrderItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    name: { type: String, required: true, trim: true, maxlength: 140 },
    image: { type: String, trim: true, maxlength: 500, default: null },
    unit: { type: String, required: true, trim: true, maxlength: 40 },
    regularPrice: {
      type: Number,
      required: true,
      min: [0, "Regular price cannot be negative."],
      validate: { validator: Number.isInteger, message: "Regular price must be an integer number of poisha." },
    },
    unitPrice: {
      type: Number,
      required: true,
      min: [0, "Unit price cannot be negative."],
      validate: { validator: Number.isInteger, message: "Unit price must be an integer number of poisha." },
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, "Quantity must be at least 1."],
      validate: { validator: Number.isInteger, message: "Quantity must be an integer." },
    },
    lineTotal: {
      type: Number,
      required: true,
      min: [0, "Line total cannot be negative."],
      validate: { validator: Number.isInteger, message: "Line total must be an integer number of poisha." },
    },
  },
  { _id: false },
);

const statusEventSchema = new Schema<OrderStatusEvent>(
  {
    status: { type: String, enum: [...ORDER_STATUSES], required: true },
    at: { type: Date, required: true, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: "User", default: null },
    note: { type: String, trim: true, maxlength: 300, default: null },
  },
  { _id: false },
);

const deliveryAddressSchema = new Schema<DeliveryAddress>(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    address: { type: String, required: true, trim: true, maxlength: 300 },
    city: { type: String, trim: true, maxlength: 80, default: null },
    note: { type: String, trim: true, maxlength: 300, default: null },
  },
  { _id: false },
);

const orderSchema = new Schema<Order>(
  {
    orderNumber: { type: String, required: true, trim: true, maxlength: 40 },
    checkoutGroup: { type: String, required: true, trim: true, maxlength: 64 },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    store: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    items: {
      type: [orderItemSchema],
      required: true,
      validate: {
        validator: (items: OrderItem[]) => items.length > 0,
        message: "An order must contain at least one item.",
      },
    },
    subtotal: moneyField("Subtotal"),
    discountTotal: moneyField("Discount total"),
    deliveryCharge: moneyField("Delivery charge"),
    total: moneyField("Total"),
    deliveryAddress: { type: deliveryAddressSchema, required: true },
    paymentMethod: { type: String, enum: [...PAYMENT_METHODS], required: true },
    paymentStatus: { type: String, enum: [...ORDER_PAYMENT_STATUSES], default: "unpaid", required: true },
    status: { type: String, enum: [...ORDER_STATUSES], default: "pending", required: true },
    statusHistory: { type: [statusEventSchema], default: [] },
    cancelledBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    cancelReason: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true, versionKey: false },
);

orderSchema.index({ orderNumber: 1 }, { unique: true, name: "orderNumber_unique" });
orderSchema.index({ checkoutGroup: 1 }, { name: "checkoutGroup" });
orderSchema.index({ customer: 1, createdAt: -1 }, { name: "customer_createdAt" });
orderSchema.index({ store: 1, status: 1 }, { name: "store_status" });
orderSchema.index({ store: 1, createdAt: -1 }, { name: "store_createdAt" });
orderSchema.index({ store: 1, paymentStatus: 1 }, { name: "store_paymentStatus" });
orderSchema.index({ status: 1, createdAt: -1 }, { name: "status_createdAt" });

export const OrderModel = model<Order>("Order", orderSchema);
