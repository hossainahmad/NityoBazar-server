import { Router, type Request } from "express";

import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import {
  createManagerProduct,
  deleteManagerProduct,
  getManagerOrder,
  getManagerOverview,
  getManagerProduct,
  getManagerStore,
  listManagerOrders,
  listManagerProducts,
  updateManagerInventory,
  updateManagerOrderStatus,
  updateManagerProduct,
  updateManagerStore,
} from "./manager.service.js";
import {
  createManagerProductSchema,
  listManagerOrdersQuerySchema,
  listManagerProductsQuerySchema,
  managerIdParamsSchema,
  updateManagerInventorySchema,
  updateManagerOrderStatusSchema,
  updateManagerProductSchema,
  updateManagerStoreSchema,
  type CreateManagerProductInput,
  type ListManagerOrdersQuery,
  type ListManagerProductsQuery,
  type UpdateManagerInventoryInput,
  type UpdateManagerOrderStatusInput,
  type UpdateManagerProductInput,
  type UpdateManagerStoreInput,
} from "./manager.validation.js";

function currentUserId(req: Request): string {
  if (!req.user) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
  }
  return req.user.id;
}

/**
 * Store-manager endpoints. Every route is restricted to active `manager`
 * accounts and scoped to the store assigned to that manager in MongoDB; the
 * store id is never accepted from the client.
 */
export function createManagerRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireRole("manager"));

  router.get("/overview", async (req, res) => {
    const result = await getManagerOverview(currentUserId(req));
    sendSuccess(res, result);
  });

  router.get("/store", async (req, res) => {
    const result = await getManagerStore(currentUserId(req));
    sendSuccess(res, result);
  });

  router.patch("/store", validate({ body: updateManagerStoreSchema }), async (req, res) => {
    const input = getValidated<UpdateManagerStoreInput>(req, "body");
    const result = await updateManagerStore(currentUserId(req), input);
    sendSuccess(res, result);
  });

  router.get("/products", validate({ query: listManagerProductsQuerySchema }), async (req, res) => {
    const query = getValidated<ListManagerProductsQuery>(req, "query");
    const result = await listManagerProducts(currentUserId(req), query);
    sendSuccess(res, { products: result.products }, 200, result.meta);
  });

  router.post("/products", validate({ body: createManagerProductSchema }), async (req, res) => {
    const input = getValidated<CreateManagerProductInput>(req, "body");
    const result = await createManagerProduct(currentUserId(req), input);
    sendSuccess(res, result, 201);
  });

  router.get("/products/:id", validate({ params: managerIdParamsSchema }), async (req, res) => {
    const { id } = getValidated<{ id: string }>(req, "params");
    const result = await getManagerProduct(currentUserId(req), id);
    sendSuccess(res, result);
  });

  router.patch(
    "/products/:id",
    validate({ params: managerIdParamsSchema, body: updateManagerProductSchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const input = getValidated<UpdateManagerProductInput>(req, "body");
      const result = await updateManagerProduct(currentUserId(req), id, input);
      sendSuccess(res, result);
    },
  );

  router.patch(
    "/products/:id/inventory",
    validate({ params: managerIdParamsSchema, body: updateManagerInventorySchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const input = getValidated<UpdateManagerInventoryInput>(req, "body");
      const result = await updateManagerInventory(currentUserId(req), id, input);
      sendSuccess(res, result);
    },
  );

  router.delete("/products/:id", validate({ params: managerIdParamsSchema }), async (req, res) => {
    const { id } = getValidated<{ id: string }>(req, "params");
    const result = await deleteManagerProduct(currentUserId(req), id);
    sendSuccess(res, result);
  });

  router.get("/orders", validate({ query: listManagerOrdersQuerySchema }), async (req, res) => {
    const query = getValidated<ListManagerOrdersQuery>(req, "query");
    const result = await listManagerOrders(currentUserId(req), query);
    sendSuccess(res, { orders: result.orders }, 200, result.meta);
  });

  router.get("/orders/:id", validate({ params: managerIdParamsSchema }), async (req, res) => {
    const { id } = getValidated<{ id: string }>(req, "params");
    const result = await getManagerOrder(currentUserId(req), id);
    sendSuccess(res, result);
  });

  router.patch(
    "/orders/:id/status",
    validate({ params: managerIdParamsSchema, body: updateManagerOrderStatusSchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const input = getValidated<UpdateManagerOrderStatusInput>(req, "body");
      const result = await updateManagerOrderStatus(currentUserId(req), id, input);
      sendSuccess(res, result);
    },
  );

  return router;
}
