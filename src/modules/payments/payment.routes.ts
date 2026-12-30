import { Router, type Request, type Response } from "express";
import type { Logger } from "pino";

import { env } from "../../config/env.js";
import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import {
  getPaymentStatusForCustomer,
  processPaymentCallback,
  processStripeWebhookEvent,
  retryPendingPayment,
  type PaymentCallbackOutcome,
} from "./payment.service.js";
import {
  initPaymentSchema,
  paymentNumberParamSchema,
  redirectOutcomeParamsSchema,
  type InitPaymentInput,
  type PaymentNumberParams,
  type RedirectOutcomeParams,
} from "./payment.validation.js";
import type { SslCommerzGateway } from "./sslcommerz.gateway.js";
import type { StripeGateway } from "./stripe.gateway.js";

export interface PaymentsRouterDeps {
  sslCommerzGateway: SslCommerzGateway;
  stripeGateway: StripeGateway;
  logger?: Logger;
}

const PAYMENT_NUMBER_PATTERN = /^[A-Za-z0-9-]{4,40}$/;

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function extractPaymentNumber(req: Request): string | undefined {
  const query = readRecord(req.query);
  const body = readRecord(req.body);
  const candidate = readString(query, "payment") ?? readString(body, "tran_id");
  if (!candidate || !PAYMENT_NUMBER_PATTERN.test(candidate)) return undefined;
  return candidate;
}

function extractValId(req: Request): string | undefined {
  const query = readRecord(req.query);
  const body = readRecord(req.body);
  return readString(query, "val_id") ?? readString(body, "val_id");
}

function ipnOutcomeFromStatus(status: string | undefined): PaymentCallbackOutcome {
  const normalized = status?.trim().toUpperCase() ?? "";
  if (normalized === "FAILED" || normalized === "FAIL") return "fail";
  if (normalized === "CANCELLED" || normalized === "CANCELED" || normalized === "CANCEL") {
    return "cancel";
  }
  return "success";
}

function redirectToClientOutcome(
  res: Response,
  outcome: PaymentCallbackOutcome,
  paymentNumber?: string,
): void {
  const url = new URL(`/checkout/payment/${outcome}`, env.CLIENT_ORIGIN);
  if (paymentNumber) url.searchParams.set("payment", paymentNumber);
  res.redirect(302, url.toString());
}

/**
 * Payment routes: SSLCommerz IPN/redirect callbacks (validated server-side,
 * never trusted from the browser) plus authenticated retry and status APIs.
 */
export function createPaymentsRouter(deps: PaymentsRouterDeps): Router {
  const router = Router();
  const { sslCommerzGateway, stripeGateway, logger } = deps;

  // --- Public gateway callbacks --------------------------------------------

  router.post("/sslcommerz/ipn", async (req, res) => {
    const body = readRecord(req.body);
    const paymentNumber = extractPaymentNumber(req);
    if (!paymentNumber) {
      throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "Payment callback is missing a transaction id.");
    }

    const outcome = ipnOutcomeFromStatus(readString(body, "status"));
    const result = await processPaymentCallback({
      paymentNumber,
      outcome,
      valId: outcome === "success" ? extractValId(req) : undefined,
      gateway: sslCommerzGateway,
    });

    sendSuccess(res, { received: true, paymentNumber: result.paymentNumber, status: result.status });
  });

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

  const handleRedirect = async (req: Request, res: Response): Promise<void> => {
    const { outcome } = getValidated<RedirectOutcomeParams>(req, "params");
    const paymentNumber = extractPaymentNumber(req);

    if (!paymentNumber) {
      redirectToClientOutcome(res, outcome === "success" ? "fail" : outcome);
      return;
    }

    try {
      await processPaymentCallback({
        paymentNumber,
        outcome,
        valId: outcome === "success" ? extractValId(req) : undefined,
        gateway: sslCommerzGateway,
      });
      redirectToClientOutcome(res, outcome, paymentNumber);
    } catch (error) {
      logger?.warn(
        {
          paymentNumber,
          outcome,
          error: error instanceof Error ? error.message : "Unknown payment redirect error",
        },
        "Payment redirect callback could not be verified",
      );
      redirectToClientOutcome(res, outcome === "success" ? "fail" : outcome, paymentNumber);
    }
  };

  router.get(
    "/sslcommerz/redirect/:outcome",
    validate({ params: redirectOutcomeParamsSchema }),
    handleRedirect,
  );
  router.post(
    "/sslcommerz/redirect/:outcome",
    validate({ params: redirectOutcomeParamsSchema }),
    handleRedirect,
  );

  // --- Authenticated payment APIs ------------------------------------------

  router.use(requireAuth, requireRole("customer"));

  router.post("/init", validate({ body: initPaymentSchema }), async (req, res) => {
    const { paymentNumber } = getValidated<InitPaymentInput>(req, "body");
    if (!req.user) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
    }
    const result = await retryPendingPayment(
      req.user.id,
      paymentNumber,
      sslCommerzGateway,
      stripeGateway,
    );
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
