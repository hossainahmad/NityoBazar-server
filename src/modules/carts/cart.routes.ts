import { Router, type Request } from "express";

import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import {
  addCartItem,
  clearCart,
  getCart,
  removeCartItem,
  updateCartItem,
} from "./cart.service.js";
import {
  addCartItemSchema,
  cartProductParamsSchema,
  updateCartItemSchema,
  type AddCartItemInput,
  type CartProductParams,
  type UpdateCartItemInput,
} from "./cart.validation.js";

function currentUserId(req: Request): string {
  if (!req.user) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
  }
  return req.user.id;
}

/** Persistent, server-priced shopping cart for active customers. */
export function createCartRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireRole("customer"));

  router.get("/", async (req, res) => {
    const cart = await getCart(currentUserId(req));
    sendSuccess(res, { cart });
  });

  router.post("/items", validate({ body: addCartItemSchema }), async (req, res) => {
    const input = getValidated<AddCartItemInput>(req, "body");
    const cart = await addCartItem(currentUserId(req), input.productId, input.quantity);
    sendSuccess(res, { cart });
  });

  router.patch(
    "/items/:productId",
    validate({ params: cartProductParamsSchema, body: updateCartItemSchema }),
    async (req, res) => {
      const { productId } = getValidated<CartProductParams>(req, "params");
      const { quantity } = getValidated<UpdateCartItemInput>(req, "body");
      const cart = await updateCartItem(currentUserId(req), productId, quantity);
      sendSuccess(res, { cart });
    },
  );

  router.delete(
    "/items/:productId",
    validate({ params: cartProductParamsSchema }),
    async (req, res) => {
      const { productId } = getValidated<CartProductParams>(req, "params");
      const cart = await removeCartItem(currentUserId(req), productId);
      sendSuccess(res, { cart });
    },
  );

  router.delete("/", async (req, res) => {
    const cart = await clearCart(currentUserId(req));
    sendSuccess(res, { cart });
  });

  return router;
}
