import { Router } from "express";

import { sendSuccess } from "../../lib/api-response.js";
import { listCategories } from "./category.service.js";

/** Public category directory: `GET /api/categories`. */
export function createCategoriesRouter(): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    const categories = await listCategories();
    sendSuccess(res, { categories });
  });

  return router;
}
