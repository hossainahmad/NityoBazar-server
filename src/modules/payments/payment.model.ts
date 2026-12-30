import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

import { PAYMENT_METHODS, type PaymentMethod } from "../orders/order.model.js";

export const PAYMENT_STATUSES = ["pending", "paid", "failed", "cancelled", "refunded"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * One payment attempt per checkout group (all store orders of a checkout).
 * Gateway browser redirects are never trusted on their own; server-verified
 * provider callbacks are required before a payment is marked paid.
 */
export interface Payment {
  _id: Types.ObjectId;
  paymentNumber: string;
  checkoutGroup: string;
  customer: Types.ObjectId;
  method: PaymentMethod;
  provider: string;
  amount: number;
  status: PaymentStatus;
  /** SSLCommerz bank_tran_id. */
  providerRef?: string | null;
  /** SSLCommerz val_id that was validated server-side. */
  validationId?: string | null;
  /** Stripe Checkout session id used to correlate signed webhook events. */
  checkoutSessionId?: string | null;
  paidAt?: Date | null;
  failureReason?: string | null;
  /** Sanitized subset of the gateway validation payload (never raw secrets). */
  rawValidated?: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<Payment>(
  {
    paymentNumber: { type: String, required: true, trim: true, maxlength: 40 },
    checkoutGroup: { type: String, required: true, trim: true, maxlength: 64 },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    method: { type: String, enum: [...PAYMENT_METHODS], required: true },
    provider: { type: String, required: true, trim: true, maxlength: 40, default: "cod" },
    amount: {
      type: Number,
      required: true,
      min: [0, "Amount cannot be negative."],
      max: [1_000_000_000, "Amount is too large."],
      validate: { validator: Number.isInteger, message: "Amount must be an integer number of poisha." },
    },
    status: { type: String, enum: [...PAYMENT_STATUSES], default: "pending", required: true },
    providerRef: { type: String, trim: true, maxlength: 120, default: null },
    validationId: { type: String, trim: true, maxlength: 120, default: null },
    checkoutSessionId: { type: String, trim: true, maxlength: 120, default: null },
    paidAt: { type: Date, default: null },
    failureReason: { type: String, trim: true, maxlength: 300, default: null },
    rawValidated: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, versionKey: false },
);

paymentSchema.index({ paymentNumber: 1 }, { unique: true, name: "paymentNumber_unique" });
paymentSchema.index({ checkoutGroup: 1 }, { name: "checkoutGroup" });
paymentSchema.index({ customer: 1, createdAt: -1 }, { name: "customer_createdAt" });
paymentSchema.index({ status: 1, createdAt: -1 }, { name: "status_createdAt" });

export const PaymentModel = model<Payment>("Payment", paymentSchema);
