import Stripe from "stripe";

import { AppError } from "../../lib/app-error.js";

export interface StripeConfig {
  secretKey?: string;
  webhookSecret?: string;
}

export interface StripeCheckoutInput {
  paymentNumber: string;
  amount: number;
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
}

export interface StripeCheckoutResult {
  sessionId: string;
  checkoutUrl: string;
}

export interface StripeWebhookEvent {
  type: string;
  session: {
    id: string;
    paymentNumber: string | null;
    paymentStatus: string;
    amountTotal: number | null;
    currency: string | null;
    paymentIntentId: string | null;
  } | null;
}

export interface StripeGateway {
  readonly configured: boolean;
  createCheckoutSession(input: StripeCheckoutInput): Promise<StripeCheckoutResult>;
  expireCheckoutSession(sessionId: string): Promise<void>;
  verifyWebhook(payload: Buffer, signature: string): StripeWebhookEvent;
}

const GATEWAY_TIMEOUT_MS = 15_000;

export function createStripeGateway(config: StripeConfig): StripeGateway {
  const secretKey = config.secretKey?.trim();
  const webhookSecret = config.webhookSecret?.trim();
  const stripe = secretKey ? new Stripe(secretKey, { timeout: GATEWAY_TIMEOUT_MS }) : null;
  const configured = Boolean(stripe && webhookSecret);

  return {
    configured,

    async createCheckoutSession(input): Promise<StripeCheckoutResult> {
      if (!stripe || !webhookSecret) {
        throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Stripe payments are not configured on this server.");
      }

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        client_reference_id: input.paymentNumber,
        customer_email: input.customerEmail,
        metadata: { paymentNumber: input.paymentNumber },
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "bdt",
              unit_amount: input.amount,
              product_data: { name: `NityoBazar order ${input.paymentNumber}` },
            },
          },
        ],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      });

      if (!session.url) {
        throw new Error("Stripe did not return a Checkout URL.");
      }

      const checkoutUrl = new URL(session.url);
      if (checkoutUrl.protocol !== "https:") {
        throw new Error("Stripe returned an invalid Checkout URL.");
      }

      return { sessionId: session.id, checkoutUrl: checkoutUrl.toString() };
    },

    async expireCheckoutSession(sessionId): Promise<void> {
      if (!stripe || !webhookSecret) {
        throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Stripe payments are not configured on this server.");
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.status === "complete") {
        throw new AppError(
          409,
          "PAYMENT_NOT_RETRYABLE",
          "This Checkout session has already been completed and is awaiting payment confirmation.",
        );
      }
      if (session.status === "open") {
        await stripe.checkout.sessions.expire(sessionId);
      }
    },

    verifyWebhook(payload, signature): StripeWebhookEvent {
      if (!stripe || !webhookSecret) {
        throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Stripe payments are not configured on this server.");
      }

      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(payload, signature, webhookSecret);
      } catch {
        throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "Stripe webhook signature is invalid.");
      }

      if (
        event.type !== "checkout.session.completed" &&
        event.type !== "checkout.session.async_payment_succeeded" &&
        event.type !== "checkout.session.async_payment_failed" &&
        event.type !== "checkout.session.expired"
      ) {
        return { type: event.type, session: null };
      }

      const session = event.data.object as Stripe.Checkout.Session;
      const paymentIntentId =
        typeof session.payment_intent === "string" ? session.payment_intent : null;

      return {
        type: event.type,
        session: {
          id: session.id,
          paymentNumber: session.metadata?.paymentNumber ?? session.client_reference_id ?? null,
          paymentStatus: session.payment_status,
          amountTotal: session.amount_total,
          currency: session.currency,
          paymentIntentId,
        },
      };
    },
  };
}
