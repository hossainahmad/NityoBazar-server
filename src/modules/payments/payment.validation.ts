import { z } from "zod";

export const paymentNumberParamSchema = z.object({
  paymentNumber: z
    .string()
    .trim()
    .min(4, "Payment number is invalid.")
    .max(40, "Payment number is invalid.")
    .regex(/^[A-Za-z0-9-]+$/, "Payment number is invalid."),
});

export type PaymentNumberParams = z.infer<typeof paymentNumberParamSchema>;

export const initPaymentSchema = z.object({
  paymentNumber: z
    .string()
    .trim()
    .min(4, "Payment number is invalid.")
    .max(40, "Payment number is invalid.")
    .regex(/^[A-Za-z0-9-]+$/, "Payment number is invalid."),
});

export type InitPaymentInput = z.infer<typeof initPaymentSchema>;

export const redirectOutcomeParamsSchema = z.object({
  outcome: z.enum(["success", "fail", "cancel"]),
});

export type RedirectOutcomeParams = z.infer<typeof redirectOutcomeParamsSchema>;
