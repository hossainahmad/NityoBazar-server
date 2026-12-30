import { z } from "zod";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Identifier is invalid.");

const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export const deliveryAddressInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Recipient name must be at least 2 characters.")
    .max(80, "Recipient name must be at most 80 characters."),
  phone: z
    .string()
    .trim()
    .min(6, "Enter a valid contact number.")
    .max(20, "Contact number must be at most 20 characters.")
    .regex(/^[+0-9][0-9\s-]{5,19}$/, "Enter a valid contact number."),
  address: z
    .string()
    .trim()
    .min(5, "Delivery address must be at least 5 characters.")
    .max(300, "Delivery address must be at most 300 characters."),
  city: z.preprocess(
    blankToUndefined,
    z.string().trim().max(80, "City must be at most 80 characters.").optional(),
  ),
  note: z.preprocess(
    blankToUndefined,
    z.string().trim().max(300, "Delivery note must be at most 300 characters.").optional(),
  ),
});

export const checkoutSchema = z.object({
  mode: z.enum(["preview", "place"], { error: "Mode must be preview or place." }).default("place"),
  paymentMethod: z
    .enum(["cod", "sslcommerz", "stripe"], { error: "Payment method must be COD, SSLCommerz or Stripe." })
    .default("cod"),
  deliveryAddress: deliveryAddressInputSchema,
});

export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const listOrdersQuerySchema = z.object({
  page: z.coerce.number().int("Page must be an integer.").min(1, "Page must be at least 1.").default(1),
  limit: z.coerce
    .number()
    .int("Limit must be an integer.")
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit must be at most 50.")
    .default(10),
});

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

export const orderIdParamsSchema = z.object({
  id: objectIdSchema,
});

export const cancelOrderSchema = z.preprocess(
  (value) => value ?? {},
  z.object({
    reason: z.preprocess(
      blankToUndefined,
      z.string().trim().max(300, "Cancellation reason must be at most 300 characters.").optional(),
    ),
  }),
);

export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;
