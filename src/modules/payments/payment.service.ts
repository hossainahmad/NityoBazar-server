import mongoose, { Types } from "mongoose";

import { env } from "../../config/env.js";
import { AppError } from "../../lib/app-error.js";
import { CartModel, MAX_CART_ITEM_QUANTITY } from "../carts/cart.model.js";
import { OrderModel, type DeliveryAddress, type Order } from "../orders/order.model.js";
import { restoreStockForItems } from "../orders/order-stock.js";
import { presentOrders } from "../orders/order.mapper.js";
import type { PublicOrder } from "../orders/order.presenter.js";
import { UserModel } from "../users/user.model.js";
import type { Payment, PaymentStatus } from "./payment.model.js";
import { PaymentModel } from "./payment.model.js";
import { toPublicPayment, type PublicPayment } from "./payment.presenter.js";
import type { SslCommerzGateway } from "./sslcommerz.gateway.js";
import type { StripeGateway, StripeWebhookEvent } from "./stripe.gateway.js";
import { recordTransaction } from "./transaction.helper.js";

export type PaymentCallbackOutcome = "success" | "fail" | "cancel";

export interface PaymentCallbackInput {
  paymentNumber: string;
  outcome: PaymentCallbackOutcome;
  valId?: string | null;
  gateway: SslCommerzGateway;
}

export interface PaymentCallbackResult {
  paymentNumber: string;
  status: PaymentStatus;
}

const PAYMENT_FAILED_REASON = "Payment failed or was declined.";
const PAYMENT_CANCELLED_REASON = "Payment was cancelled by the customer.";

export function parseGatewayAmountToPoisha(value: string | number | null): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    const poisha = Math.round(value * 100);
    return Number.isSafeInteger(poisha) ? poisha : null;
  }

  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;

  const [wholePart, fractionPart = ""] = trimmed.split(".");
  const whole = Number(wholePart);
  const fraction = Number((fractionPart + "00").slice(0, 2));
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(fraction)) return null;

  const poisha = whole * 100 + fraction;
  return Number.isSafeInteger(poisha) ? poisha : null;
}

/** Calls the gateway init endpoint with our server callback URLs. */
export async function initPaymentGateway(
  payment: Pick<Payment, "paymentNumber" | "amount" | "checkoutGroup">,
  orders: Pick<Order, "deliveryAddress">[],
  user: { name: string; email: string },
  gateway: SslCommerzGateway,
): Promise<string> {
  const address: DeliveryAddress | undefined = orders[0]?.deliveryAddress;
  if (!address) {
    throw new AppError(409, "ORDER_NOT_AVAILABLE", "The order for this payment is no longer available.");
  }

  const apiBase = env.API_PUBLIC_URL.replace(/\/+$/, "");
  const callbackBase = `${apiBase}/api/payments/sslcommerz/redirect`;
  const encodedPayment = encodeURIComponent(payment.paymentNumber);

  const result = await gateway.init({
    paymentNumber: payment.paymentNumber,
    amount: payment.amount,
    customer: {
      name: address.name || user.name,
      email: user.email,
      phone: address.phone,
      address: address.address,
      city: address.city ?? null,
    },
    productName: `NityoBazar order ${payment.paymentNumber}`,
    successUrl: `${callbackBase}/success?payment=${encodedPayment}`,
    failUrl: `${callbackBase}/fail?payment=${encodedPayment}`,
    cancelUrl: `${callbackBase}/cancel?payment=${encodedPayment}`,
    ipnUrl: `${apiBase}/api/payments/sslcommerz/ipn`,
  });

  return result.redirectUrl;
}

export async function initStripePaymentGateway(
  payment: Pick<Payment, "paymentNumber" | "amount" | "checkoutSessionId">,
  user: { email: string },
  gateway: StripeGateway,
): Promise<string> {
  if (!gateway.configured) {
    throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Stripe payments are not configured on this server.");
  }

  if (payment.checkoutSessionId) {
    await gateway.expireCheckoutSession(payment.checkoutSessionId);
  }

  const paymentNumber = encodeURIComponent(payment.paymentNumber);
  const result = await gateway.createCheckoutSession({
    paymentNumber: payment.paymentNumber,
    amount: payment.amount,
    customerEmail: user.email,
    successUrl: `${env.CLIENT_ORIGIN}/checkout/payment/success?payment=${paymentNumber}&session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${env.CLIENT_ORIGIN}/checkout/payment/cancel?payment=${paymentNumber}`,
  });
  const updated = await PaymentModel.updateOne(
    { paymentNumber: payment.paymentNumber, status: "pending" },
    { $set: { checkoutSessionId: result.sessionId } },
  );
  if (updated.matchedCount !== 1) {
    throw new AppError(409, "PAYMENT_NOT_RETRYABLE", "This payment is no longer pending.");
  }

  return result.checkoutUrl;
}

async function loadOrderNumbers(
  checkoutGroup: string,
  session?: mongoose.ClientSession | null,
): Promise<string[]> {
  const query = OrderModel.find({ checkoutGroup }).select({ orderNumber: 1 }).lean();
  if (session) query.session(session);
  const orders = await query;
  return orders.map((order) => order.orderNumber);
}

async function markPaymentPaid(
  payment: Pick<
    Payment,
    "_id" | "paymentNumber" | "checkoutGroup" | "amount" | "method" | "customer" | "status"
  >,
  validation: {
    status: string;
    providerRef: string | null;
    validationId: string;
    raw: Record<string, unknown>;
  },
): Promise<PaymentStatus> {
  const session = await mongoose.startSession();
  try {
    const finalStatus = await session.withTransaction(async () => {
      const updated = await PaymentModel.findOneAndUpdate(
        { _id: payment._id, status: "pending" },
        {
          $set: {
            status: "paid",
            paidAt: new Date(),
            providerRef: validation.providerRef,
            validationId: validation.validationId,
            rawValidated: validation.raw,
            failureReason: null,
          },
        },
        { session, returnDocument: "after" },
      );

      if (!updated) {
        const current = await PaymentModel.findById(payment._id).session(session).lean();
        return current?.status ?? payment.status;
      }

      await OrderModel.updateMany(
        { checkoutGroup: payment.checkoutGroup },
        { $set: { paymentStatus: "paid" } },
        { session },
      );

      const orderNumbers = await loadOrderNumbers(payment.checkoutGroup, session);
      await recordTransaction({
        transactionId: `${payment.paymentNumber}-SUCCESS`,
        payment: payment._id,
        checkoutGroup: payment.checkoutGroup,
        orderNumbers,
        customer: payment.customer,
        amount: payment.amount,
        method: payment.method,
        status: "success",
        providerStatus: validation.status,
        rawMeta: {
          validationId: validation.validationId,
          providerRef: validation.providerRef,
        },
        session,
      });

      return "paid" as PaymentStatus;
    });

    return finalStatus as PaymentStatus;
  } finally {
    await session.endSession();
  }
}

async function markPaymentFailedOrCancelled(
  payment: Pick<
    Payment,
    "_id" | "paymentNumber" | "checkoutGroup" | "amount" | "method" | "customer" | "status"
  >,
  outcome: "fail" | "cancel",
): Promise<PaymentStatus> {
  const targetStatus: PaymentStatus = outcome === "fail" ? "failed" : "cancelled";
  const reason = outcome === "fail" ? PAYMENT_FAILED_REASON : PAYMENT_CANCELLED_REASON;
  const session = await mongoose.startSession();

  try {
    const finalStatus = await session.withTransaction(async () => {
      const updated = await PaymentModel.findOneAndUpdate(
        { _id: payment._id, status: "pending" },
        { $set: { status: targetStatus, failureReason: reason } },
        { session, returnDocument: "after" },
      );

      if (!updated) {
        const current = await PaymentModel.findById(payment._id).session(session).lean();
        return current?.status ?? payment.status;
      }

      const orders = await OrderModel.find({ checkoutGroup: payment.checkoutGroup })
        .session(session)
        .lean();
      const pendingOrders = orders.filter((order) => order.status === "pending");
      const now = new Date();

      if (pendingOrders.length > 0) {
        await OrderModel.updateMany(
          {
            _id: mongoose.trusted({ $in: pendingOrders.map((order) => order._id) }),
            status: "pending",
          },
          {
            $set: {
              status: "cancelled",
              paymentStatus: "failed",
              cancelledBy: null,
              cancelReason: reason,
            },
            $push: {
              statusHistory: {
                status: "cancelled",
                at: now,
                by: null,
                note: reason,
              },
            },
          },
          { session },
        );

        await restoreStockForItems(
          pendingOrders.flatMap((order) => order.items),
          session,
        );
      }

      await recordTransaction({
        transactionId: `${payment.paymentNumber}-${outcome === "fail" ? "FAILED" : "CANCELLED"}`,
        payment: payment._id,
        checkoutGroup: payment.checkoutGroup,
        orderNumbers: orders.map((order) => order.orderNumber),
        customer: payment.customer,
        amount: payment.amount,
        method: payment.method,
        status: targetStatus === "failed" ? "failed" : "cancelled",
        providerStatus: targetStatus,
        rawMeta: { reason },
        session,
      });

      return targetStatus as PaymentStatus;
    });

    return finalStatus as PaymentStatus;
  } finally {
    await session.endSession();
  }
}

/**
 * Processes a gateway callback (IPN or browser redirect). Success callbacks
 * are only trusted after server-side validation and strict amount/currency/
 * transaction checks. Failed/cancelled callbacks cancel orders and restore
 * stock exactly once; duplicate callbacks are no-ops.
 */
export async function processPaymentCallback(
  input: PaymentCallbackInput,
): Promise<PaymentCallbackResult> {
  const payment = await PaymentModel.findOne({ paymentNumber: input.paymentNumber }).lean();
  if (!payment) {
    throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
  }
  if (payment.method !== "sslcommerz") {
    throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "This payment does not use an online gateway.");
  }

  if (input.outcome === "fail" || input.outcome === "cancel") {
    const status = await markPaymentFailedOrCancelled(payment, input.outcome);
    return { paymentNumber: payment.paymentNumber, status };
  }

  // Already settled payments are idempotent no-ops.
  if (payment.status !== "pending") {
    return { paymentNumber: payment.paymentNumber, status: payment.status };
  }

  if (!input.gateway.configured) {
    throw new AppError(
      503,
      "PAYMENT_NOT_CONFIGURED",
      "Online payments are not configured on this server.",
    );
  }

  const valId = input.valId?.trim();
  if (!valId) {
    throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "Payment validation data is missing.");
  }

  let validation;
  try {
    validation = await input.gateway.validate({ valId });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      502,
      "PAYMENT_VALIDATION_FAILED",
      "We could not verify this payment with the gateway.",
    );
  }

  const status = validation.status.trim().toUpperCase();
  const amountPoisha = parseGatewayAmountToPoisha(validation.amount);
  const currency = validation.currency?.trim().toUpperCase() ?? "";
  const tranId = validation.tranId?.trim() ?? "";

  if (
    (status !== "VALID" && status !== "VALIDATED") ||
    tranId !== payment.paymentNumber ||
    amountPoisha === null ||
    amountPoisha !== payment.amount ||
    currency !== "BDT"
  ) {
    throw new AppError(
      400,
      "PAYMENT_VALIDATION_MISMATCH",
      "The payment details could not be verified.",
    );
  }

  const finalStatus = await markPaymentPaid(payment, {
    status,
    providerRef: validation.bankTranId ?? null,
    validationId: validation.valId ?? valId,
    raw: validation.raw,
  });

  return { paymentNumber: payment.paymentNumber, status: finalStatus };
}

export async function processStripeWebhookEvent(
  event: StripeWebhookEvent,
): Promise<PaymentCallbackResult | null> {
  const session = event.session;
  if (!session || !session.paymentNumber) return null;

  const payment = await PaymentModel.findOne({ paymentNumber: session.paymentNumber }).lean();
  if (!payment) {
    throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
  }
  if (payment.method !== "stripe") {
    throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "This payment does not use Stripe.");
  }

  // A retried or expired older Checkout session must not settle a newer attempt.
  if (payment.checkoutSessionId !== session.id || payment.status !== "pending") {
    return { paymentNumber: payment.paymentNumber, status: payment.status };
  }

  if (event.type === "checkout.session.expired") {
    const status = await markPaymentFailedOrCancelled(payment, "cancel");
    return { paymentNumber: payment.paymentNumber, status };
  }
  if (event.type === "checkout.session.async_payment_failed") {
    const status = await markPaymentFailedOrCancelled(payment, "fail");
    return { paymentNumber: payment.paymentNumber, status };
  }

  if (session.paymentStatus !== "paid") {
    return { paymentNumber: payment.paymentNumber, status: payment.status };
  }

  if (
    session.amountTotal !== payment.amount ||
    session.currency?.trim().toUpperCase() !== "BDT"
  ) {
    throw new AppError(
      400,
      "PAYMENT_VALIDATION_MISMATCH",
      "The payment details could not be verified.",
    );
  }

  const status = await markPaymentPaid(payment, {
    status: session.paymentStatus,
    providerRef: session.paymentIntentId,
    validationId: session.id,
    raw: {
      checkoutSessionId: session.id,
      paymentStatus: session.paymentStatus,
      amountTotal: session.amountTotal,
      currency: session.currency,
    },
  });
  return { paymentNumber: payment.paymentNumber, status };
}

export async function retryPendingPayment(
  userId: string,
  paymentNumber: string,
  sslCommerzGateway: SslCommerzGateway,
  stripeGateway: StripeGateway,
): Promise<{ payment: PublicPayment; paymentUrl: string }> {
  const payment = await PaymentModel.findOne({ paymentNumber, customer: userId }).lean();
  if (!payment) {
    throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
  }
  if (payment.method !== "sslcommerz" && payment.method !== "stripe") {
    throw new AppError(409, "PAYMENT_NOT_RETRYABLE", "Only online payments can be retried.");
  }
  if (payment.status !== "pending") {
    throw new AppError(409, "PAYMENT_NOT_RETRYABLE", "This payment is no longer pending.");
  }
  const gatewayConfigured =
    payment.method === "sslcommerz" ? sslCommerzGateway.configured : stripeGateway.configured;
  if (!gatewayConfigured) {
    throw new AppError(
      503,
      "PAYMENT_NOT_CONFIGURED",
      "Online payments are not configured on this server.",
    );
  }

  const [orders, user] = await Promise.all([
    OrderModel.find({ checkoutGroup: payment.checkoutGroup, customer: userId })
      .sort({ createdAt: 1 })
      .lean(),
    UserModel.findById(userId).lean(),
  ]);

  if (!user) {
    throw new AppError(404, "PROFILE_NOT_FOUND", "Your profile could not be found.");
  }
  if (orders.length === 0) {
    throw new AppError(409, "PAYMENT_NOT_RETRYABLE", "The order for this payment is no longer available.");
  }

  let paymentUrl: string;
  try {
    paymentUrl =
      payment.method === "sslcommerz"
        ? await initPaymentGateway(payment, orders, user, sslCommerzGateway)
        : await initStripePaymentGateway(payment, user, stripeGateway);
  } catch (error) {
    if (error instanceof AppError && error.code === "ORDER_NOT_AVAILABLE") throw error;
    if (error instanceof AppError && error.code === "PAYMENT_NOT_RETRYABLE") throw error;
    throw new AppError(502, "PAYMENT_INIT_FAILED", "Could not start the payment. Please try again.");
  }

  return { payment: toPublicPayment(payment), paymentUrl };
}

export async function getPaymentStatusForCustomer(
  userId: string,
  paymentNumber: string,
): Promise<{ payment: PublicPayment; orders: PublicOrder[] }> {
  const payment = await PaymentModel.findOne({ paymentNumber, customer: userId }).lean();
  if (!payment) {
    throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
  }

  const orders = await OrderModel.find({
    checkoutGroup: payment.checkoutGroup,
    customer: userId,
  })
    .sort({ createdAt: 1 })
    .lean();

  return {
    payment: toPublicPayment(payment),
    orders: await presentOrders(orders),
  };
}

/** Restores a cart snapshot after a failed gateway initialization, merging new items. */
export async function restoreCartSnapshot(
  userId: string,
  originalItems: Array<{ product: Types.ObjectId; quantity: number }>,
  session: mongoose.ClientSession,
): Promise<void> {
  const cart = await CartModel.findOne({ user: userId }).session(session).lean();
  const merged = new Map<string, { product: Types.ObjectId; quantity: number }>();

  for (const item of originalItems) {
    merged.set(item.product.toString(), {
      product: new Types.ObjectId(item.product),
      quantity: item.quantity,
    });
  }
  for (const item of cart?.items ?? []) {
    const productId = item.product.toString();
    // Keep items the customer added again while the gateway was opening.
    if (item.product) {
      const existing = merged.get(productId);
      merged.set(productId, {
        product: new Types.ObjectId(item.product),
        quantity: Math.min(
          MAX_CART_ITEM_QUANTITY,
          (existing?.quantity ?? 0) + item.quantity,
        ),
      });
    }
  }

  await CartModel.updateOne(
    { user: userId },
    { $set: { items: [...merged.values()] } },
    { upsert: true, session },
  );
}
