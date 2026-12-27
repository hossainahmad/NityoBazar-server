import { Router } from "express";

import { sendSuccess } from "../../lib/api-response.js";
import { getValidated, validate } from "../../middleware/validate.js";
import { getProductBySlug, listProducts } from "./product.service.js";
import {
  listProductsQuerySchema,
  productSlugParamsSchema,
  type ListProductsQuery,
} from "./product.validation.js";

/**
 * Public catalogue endpoints:
 * - `GET /api/products` — search, filters, sorting and pagination
 * - `GET /api/products/:slug` — product detail with store/category and related items
 */
export function createProductsRouter(): Router {
  const router = Router();

  router.get("/", validate({ query: listProductsQuerySchema }), async (req, res) => {
    const query = getValidated<ListProductsQuery>(req, "query");
    const { products, meta } = await listProducts(query);
    sendSuccess(res, { products }, 200, meta);
  });

  router.get("/:slug", validate({ params: productSlugParamsSchema }), async (req, res) => {
    const { slug } = getValidated<{ slug: string }>(req, "params");
    const { product, related } = await getProductBySlug(slug);
    sendSuccess(res, { product, related });
  });

  return router;
}
