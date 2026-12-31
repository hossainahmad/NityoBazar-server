import { Router } from "express";

import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import {
  getPaymentStatusForCustomer,
  processStripeWebhookEvent,
  retryPendingPayment,
} from "./payment.service.js";
import {
  initPaymentSchema,
  paymentNumberParamSchema,
  type InitPaymentInput,
  type PaymentNumberParams,
} from "./payment.validation.js";
import type { StripeGateway } from "./stripe.gateway.js";

export interface PaymentsRouterDeps {
  stripeGateway: StripeGateway;
}

/** Payment routes: signed Stripe webhooks plus authenticated retry and status APIs. */
export function createPaymentsRouter({ stripeGateway }: PaymentsRouterDeps): Router {
  const router = Router();

  router.post("/stripe/webhook", async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : undefined;
    const signature = req.get("stripe-signature");
    if (!rawBody || !signature) {
      throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "Stripe webhook signature data is missing.");
    }

    const event = stripeGateway.verifyWebhook(rawBody, signature);
    await processStripeWebhookEvent(event);
    sendSuccess(res, { received: true });
  });

  router.use(requireAuth, requireRole("customer"));

  router.post("/init", validate({ body: initPaymentSchema }), async (req, res) => {
    const { paymentNumber } = getValidated<InitPaymentInput>(req, "body");
    if (!req.user) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
    }
    const result = await retryPendingPayment(req.user.id, paymentNumber, stripeGateway);
    sendSuccess(res, result);
  });

  router.get(
    "/:paymentNumber/status",
    validate({ params: paymentNumberParamSchema }),
    async (req, res) => {
      const { paymentNumber } = getValidated<PaymentNumberParams>(req, "params");
      if (!req.user) {
        throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
      }
      const result = await getPaymentStatusForCustomer(req.user.id, paymentNumber);
      sendSuccess(res, result);
    },
  );

  return router;
}
