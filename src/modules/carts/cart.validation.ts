import { z } from "zod";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Product identifier is invalid.");

const quantitySchema = z
  .number({ error: "Quantity must be a number." })
  .int("Quantity must be a whole number.")
  .min(1, "Quantity must be at least 1.");

export const addCartItemSchema = z.object({
  productId: objectIdSchema,
  quantity: quantitySchema.default(1),
});

export type AddCartItemInput = z.infer<typeof addCartItemSchema>;

export const updateCartItemSchema = z.object({
  quantity: quantitySchema,
});

export type UpdateCartItemInput = z.infer<typeof updateCartItemSchema>;

export const cartProductParamsSchema = z.object({
  productId: objectIdSchema,
});

export type CartProductParams = z.infer<typeof cartProductParamsSchema>;
