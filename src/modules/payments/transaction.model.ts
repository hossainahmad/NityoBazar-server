import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

import { PAYMENT_METHODS, type PaymentMethod } from "../orders/order.model.js";

export const TRANSACTION_STATUSES = ["initiated", "success", "failed", "cancelled", "refunded"] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

/** Append-only ledger entry for every payment lifecycle event. */
export interface Transaction {
  _id: Types.ObjectId;
  payment: Types.ObjectId;
  checkoutGroup: string;
  orderNumbers: string[];
  customer: Types.ObjectId;
  transactionId: string;
  amount: number;
  method: PaymentMethod;
  status: TransactionStatus;
  providerStatus?: string | null;
  occurredAt: Date;
  rawMeta?: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

const transactionSchema = new Schema<Transaction>(
  {
    payment: { type: Schema.Types.ObjectId, ref: "Payment", required: true },
    checkoutGroup: { type: String, required: true, trim: true, maxlength: 64 },
    orderNumbers: { type: [String], default: [] },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    transactionId: { type: String, required: true, trim: true, maxlength: 80 },
    amount: {
      type: Number,
      required: true,
      min: [0, "Amount cannot be negative."],
      max: [1_000_000_000, "Amount is too large."],
      validate: { validator: Number.isInteger, message: "Amount must be an integer number of poisha." },
    },
    method: { type: String, enum: [...PAYMENT_METHODS], required: true },
    status: { type: String, enum: [...TRANSACTION_STATUSES], required: true },
    providerStatus: { type: String, trim: true, maxlength: 60, default: null },
    occurredAt: { type: Date, required: true, default: Date.now },
    rawMeta: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, versionKey: false },
);

transactionSchema.index({ transactionId: 1 }, { unique: true, name: "transactionId_unique" });
transactionSchema.index({ customer: 1, occurredAt: -1 }, { name: "customer_occurredAt" });
transactionSchema.index({ status: 1 }, { name: "status" });
transactionSchema.index({ occurredAt: -1 }, { name: "occurredAt" });
transactionSchema.index({ payment: 1 }, { name: "payment" });

export const TransactionModel = model<Transaction>("Transaction", transactionSchema);
