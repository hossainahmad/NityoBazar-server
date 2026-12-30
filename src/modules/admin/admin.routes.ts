import { Router } from "express";

import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import { listManagers, updateManagerStatus } from "./admin.service.js";
import {
  createAdminCategory,
  createAdminStore,
  deleteAdminCategory,
  deleteAdminStore,
  getAdminAnalytics,
  getAdminCategory,
  getAdminOverview,
  getAdminStore,
  listAdminCategories,
  listAdminStores,
  listAdminTransactions,
  updateAdminCategory,
  updateAdminStore,
} from "./admin.tools.service.js";
import {
  adminCategoryIdParamsSchema,
  adminStoreIdParamsSchema,
  analyticsQuerySchema,
  createAdminCategorySchema,
  createAdminStoreSchema,
  listAdminStoresQuerySchema,
  listAdminTransactionsQuerySchema,
  listManagersQuerySchema,
  managerIdParamsSchema,
  updateAdminCategorySchema,
  updateAdminStoreSchema,
  updateManagerStatusSchema,
  type AnalyticsQuery,
  type CreateAdminCategoryInput,
  type CreateAdminStoreInput,
  type ListAdminStoresQuery,
  type ListAdminTransactionsQuery,
  type ListManagersQuery,
  type UpdateAdminCategoryInput,
  type UpdateAdminStoreInput,
  type UpdateManagerStatusInput,
} from "./admin.validation.js";

/**
 * Admin-only endpoints (Phases 3 and 7): manager approvals, platform overview
 * and analytics, store/category management and the transactions ledger.
 */
export function createAdminRouter(): Router {
  const adminRouter = Router();

  adminRouter.use(requireAuth, requireRole("admin"));

  adminRouter.get("/overview", async (_req, res) => {
    const result = await getAdminOverview();
    sendSuccess(res, result);
  });

  adminRouter.get("/analytics", validate({ query: analyticsQuerySchema }), async (req, res) => {
    const query = getValidated<AnalyticsQuery>(req, "query");
    const result = await getAdminAnalytics(query);
    sendSuccess(res, result);
  });

  adminRouter.get("/managers", validate({ query: listManagersQuerySchema }), async (req, res) => {
    const query = getValidated<ListManagersQuery>(req, "query");
    const { managers, meta } = await listManagers(query);
    sendSuccess(res, { managers }, 200, meta);
  });

  adminRouter.patch(
    "/managers/:id/status",
    validate({ params: managerIdParamsSchema, body: updateManagerStatusSchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const { status } = getValidated<UpdateManagerStatusInput>(req, "body");
      const manager = await updateManagerStatus(id, status);
      sendSuccess(res, { manager });
    },
  );

  /* --- Stores ------------------------------------------------------------- */

  adminRouter.get("/stores", validate({ query: listAdminStoresQuerySchema }), async (req, res) => {
    const query = getValidated<ListAdminStoresQuery>(req, "query");
    const { stores, meta } = await listAdminStores(query);
    sendSuccess(res, { stores }, 200, meta);
  });

  adminRouter.get("/stores/:id", validate({ params: adminStoreIdParamsSchema }), async (req, res) => {
    const { id } = getValidated<{ id: string }>(req, "params");
    const result = await getAdminStore(id);
    sendSuccess(res, result);
  });

  adminRouter.post("/stores", validate({ body: createAdminStoreSchema }), async (req, res) => {
    const input = getValidated<CreateAdminStoreInput>(req, "body");
    const result = await createAdminStore(input);
    sendSuccess(res, result, 201);
  });

  adminRouter.patch(
    "/stores/:id",
    validate({ params: adminStoreIdParamsSchema, body: updateAdminStoreSchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const input = getValidated<UpdateAdminStoreInput>(req, "body");
      const result = await updateAdminStore(id, input);
      sendSuccess(res, result);
    },
  );

  adminRouter.delete("/stores/:id", validate({ params: adminStoreIdParamsSchema }), async (req, res) => {
    const { id } = getValidated<{ id: string }>(req, "params");
    const result = await deleteAdminStore(id);
    sendSuccess(res, result);
  });

  /* --- Categories --------------------------------------------------------- */

  adminRouter.get("/categories", async (_req, res) => {
    const result = await listAdminCategories();
    sendSuccess(res, result);
  });

  adminRouter.get(
    "/categories/:id",
    validate({ params: adminCategoryIdParamsSchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const result = await getAdminCategory(id);
      sendSuccess(res, result);
    },
  );

  adminRouter.post("/categories", validate({ body: createAdminCategorySchema }), async (req, res) => {
    const input = getValidated<CreateAdminCategoryInput>(req, "body");
    const result = await createAdminCategory(input);
    sendSuccess(res, result, 201);
  });

  adminRouter.patch(
    "/categories/:id",
    validate({ params: adminCategoryIdParamsSchema, body: updateAdminCategorySchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const input = getValidated<UpdateAdminCategoryInput>(req, "body");
      const result = await updateAdminCategory(id, input);
      sendSuccess(res, result);
    },
  );

  adminRouter.delete(
    "/categories/:id",
    validate({ params: adminCategoryIdParamsSchema }),
    async (req, res) => {
      const { id } = getValidated<{ id: string }>(req, "params");
      const result = await deleteAdminCategory(id);
      sendSuccess(res, result);
    },
  );

  /* --- Transactions ------------------------------------------------------- */

  adminRouter.get(
    "/transactions",
    validate({ query: listAdminTransactionsQuerySchema }),
    async (req, res) => {
      const query = getValidated<ListAdminTransactionsQuery>(req, "query");
      const { transactions, meta } = await listAdminTransactions(query);
      sendSuccess(res, { transactions }, 200, meta);
    },
  );

  return adminRouter;
}
