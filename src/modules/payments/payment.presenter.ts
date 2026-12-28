import type { Payment, PaymentStatus } from "./payment.model.js";
import type { PaymentMethod } from "../orders/order.model.js";

export interface PublicPayment {
  id: string;
  paymentNumber: string;
  checkoutGroup: string;
  method: PaymentMethod;
  provider: string;
  amount: number;
  status: PaymentStatus;
  providerRef: string | null;
  validationId: string | null;
  paidAt: Date | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type PaymentPresenterSource = Pick<
  Payment,
  | "_id"
  | "paymentNumber"
  | "checkoutGroup"
  | "method"
  | "provider"
  | "amount"
  | "status"
  | "providerRef"
  | "validationId"
  | "paidAt"
  | "failureReason"
  | "createdAt"
  | "updatedAt"
>;

export function toPublicPayment(payment: PaymentPresenterSource): PublicPayment {
  return {
    id: payment._id.toString(),
    paymentNumber: payment.paymentNumber,
    checkoutGroup: payment.checkoutGroup,
    method: payment.method,
    provider: payment.provider,
    amount: payment.amount,
    status: payment.status,
    providerRef: payment.providerRef ?? null,
    validationId: payment.validationId ?? null,
    paidAt: payment.paidAt ?? null,
    failureReason: payment.failureReason ?? null,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}
