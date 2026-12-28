import type { ClientSession, Types } from "mongoose";

import { TransactionModel, type TransactionStatus } from "./transaction.model.js";
import type { PaymentMethod } from "../orders/order.model.js";

export interface RecordTransactionInput {
  transactionId: string;
  payment: Types.ObjectId;
  checkoutGroup: string;
  orderNumbers: string[];
  customer: Types.ObjectId;
  amount: number;
  method: PaymentMethod;
  status: TransactionStatus;
  providerStatus?: string | null;
  occurredAt?: Date;
  rawMeta?: Record<string, unknown> | null;
  session?: ClientSession | null;
}

/**
 * Append-only ledger write keyed by a deterministic transactionId. Retries or
 * duplicate callbacks collide on the same id and become a no-op.
 */
export async function recordTransaction(input: RecordTransactionInput): Promise<void> {
  try {
    await TransactionModel.updateOne(
      { transactionId: input.transactionId },
      {
        $setOnInsert: {
          payment: input.payment,
          checkoutGroup: input.checkoutGroup,
          orderNumbers: input.orderNumbers,
          customer: input.customer,
          transactionId: input.transactionId,
          amount: input.amount,
          method: input.method,
          status: input.status,
          providerStatus: input.providerStatus ?? null,
          occurredAt: input.occurredAt ?? new Date(),
          rawMeta: input.rawMeta ?? null,
        },
      },
      {
        upsert: true,
        ...(input.session ? { session: input.session } : {}),
      },
    );
  } catch (error) {
    // A concurrent duplicate insert is harmless for an immutable ledger entry.
    if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000) {
      return;
    }
    throw error;
  }
}
