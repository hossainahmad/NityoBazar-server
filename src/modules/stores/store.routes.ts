import { Router } from "express";

import { sendSuccess } from "../../lib/api-response.js";
import { getValidated, validate } from "../../middleware/validate.js";
import { getStoreBySlug, listStores } from "./store.service.js";
import {
  listStoresQuerySchema,
  storeSlugParamsSchema,
  type ListStoresQuery,
} from "./store.validation.js";

/**
 * Public store endpoints:
 * - `GET /api/stores` — active stores ordered by popularity (product count) or name
 * - `GET /api/stores/:slug` — store profile with live product statistics
 */
export function createStoresRouter(): Router {
  const router = Router();

  router.get("/", validate({ query: listStoresQuerySchema }), async (req, res) => {
    const query = getValidated<ListStoresQuery>(req, "query");
    const stores = await listStores(query);
    sendSuccess(res, { stores });
  });

  router.get("/:slug", validate({ params: storeSlugParamsSchema }), async (req, res) => {
    const { slug } = getValidated<{ slug: string }>(req, "params");
    const store = await getStoreBySlug(slug);
    sendSuccess(res, { store });
  });

  return router;
}
