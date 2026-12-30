import { Router, type Request } from "express";
import type { Logger } from "pino";

import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import type { SslCommerzGateway } from "../payments/sslcommerz.gateway.js";
import type { StripeGateway } from "../payments/stripe.gateway.js";
import {
  cancelCustomerOrder,
  getCustomerOrder,
  getCustomerOrderOverview,
  listCustomerOrders,
  placeOrder,
  previewCheckout,
} from "./order.service.js";
import {
  cancelOrderSchema,
  checkoutSchema,
  listOrdersQuerySchema,
  orderIdParamsSchema,
  type CancelOrderInput,
  type CheckoutInput,
  type ListOrdersQuery,
} from "./order.validation.js";

export interface OrdersRouterDeps {
  sslCommerzGateway: SslCommerzGateway;
  stripeGateway: StripeGateway;
  logger?: Logger;
}

function currentUserId(req: Request): string {
  if (!req.user) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
  }
  return req.user.id;
}

/** Customer checkout, order history, detail and cancellation endpoints. */
export function createOrdersRouter(deps: OrdersRouterDeps): Router {
  const router = Router();
  router.use(requireAuth, requireRole("customer"));

  router.post("/", validate({ body: checkoutSchema }), async (req, res) => {
    const input = getValidated<CheckoutInput>(req, "body");
    const userId = currentUserId(req);

    if (input.mode === "preview") {
      const result = await previewCheckout(
        userId,
        input,
        deps.sslCommerzGateway.configured,
        deps.stripeGateway.configured,
      );
      sendSuccess(res, result);
      return;
    }

    const result = await placeOrder(
      userId,
      input,
      {
        sslCommerzGateway: deps.sslCommerzGateway,
        stripeGateway: deps.stripeGateway,
        logger: deps.logger,
      },
    );
    sendSuccess(res, result, 201);
  });

  router.get("/overview", async (req, res) => {
    const overview = await getCustomerOrderOverview(currentUserId(req));
    sendSuccess(res, overview);
  });

  router.get("/", validate({ query: listOrdersQuerySchema }), async (req, res) => {
    const query = getValidated<ListOrdersQuery>(req, "query");
    const result = await listCustomerOrders(currentUserId(req), query);
    sendSuccess(res, { groups: result.groups }, 200, result.meta);
  });

  router.get("/:id", validate({ params: orderIdParamsSchema }), async (req, res) => {
    const { id } = getValidated<{ id: string }>(req, "params");
    const result = await getCustomerOrder(currentUserId(req), id);
    sendSuccess(res, result);
  });

  router.post(
    "/:id/cancel",
    validate({ params: orderIdParamsSchema, body: cancelOrderSchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const { reason } = getValidated<CancelOrderInput>(req, "body");
      const result = await cancelCustomerOrder(currentUserId(req), id, reason);
      sendSuccess(res, result);
    },
  );

  return router;
}
