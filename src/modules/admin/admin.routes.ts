import { Router } from "express";

import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import { listManagers, updateManagerStatus } from "./admin.service.js";
import {
  listManagersQuerySchema,
  managerIdParamsSchema,
  updateManagerStatusSchema,
  type ListManagersQuery,
  type UpdateManagerStatusInput,
} from "./admin.validation.js";

/**
 * Admin-only endpoints. Phase 3 provides manager approval/listing; store,
 * category, analytics and transaction management routes arrive in Phase 7.
 */
export function createAdminRouter(): Router {
  const adminRouter = Router();

  adminRouter.use(requireAuth, requireRole("admin"));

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

  return adminRouter;
}
