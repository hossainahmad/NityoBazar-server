import type { Express } from "express";
import type { HydratedDocument } from "mongoose";
import request from "supertest";

import type {
  EmailSender,
  PasswordResetEmailInput,
} from "../../src/lib/email-sender.js";
import type { DeliveryAddress } from "../../src/modules/orders/order.model.js";
import type {
  StripeCheckoutInput,
  StripeCheckoutResult,
  StripeGateway,
  StripeWebhookEvent,
} from "../../src/modules/payments/stripe.gateway.js";
import { AppError } from "../../src/lib/app-error.js";
import type { User } from "../../src/modules/users/user.model.js";
import { cookieHeader, type CookieJar } from "./auth.js";

/** In-memory email sender used to capture password reset links. */
export class FakeEmailSender implements EmailSender {
  readonly configured: boolean;
  readonly sent: PasswordResetEmailInput[] = [];
  error: Error | null = null;

  constructor(configured = true) {
    this.configured = configured;
  }

  async sendPasswordReset(input: PasswordResetEmailInput): Promise<void> {
    if (this.error) throw this.error;
    this.sent.push(input);
  }
}

/** Deterministic fake Stripe client for Checkout and webhook integration tests. */
export class FakeStripeGateway implements StripeGateway {
  readonly configured: boolean;
  readonly checkoutCalls: StripeCheckoutInput[] = [];
  readonly expiredSessionIds: string[] = [];
  readonly webhookCalls: Array<{ payload: string; signature: string }> = [];
  webhookEvent: StripeWebhookEvent | null = null;
  checkoutUrl = "https://checkout.stripe.com/c/pay/cs_test_checkout";
  checkoutError: Error | null = null;

  constructor(configured = true) {
    this.configured = configured;
  }

  async createCheckoutSession(input: StripeCheckoutInput): Promise<StripeCheckoutResult> {
    this.checkoutCalls.push(input);
    if (this.checkoutError) throw this.checkoutError;
    const sessionId = `cs_test_${this.checkoutCalls.length}`;
    return { sessionId, checkoutUrl: this.checkoutUrl };
  }

  async expireCheckoutSession(sessionId: string): Promise<void> {
    this.expiredSessionIds.push(sessionId);
  }

  verifyWebhook(payload: Buffer, signature: string): StripeWebhookEvent {
    this.webhookCalls.push({ payload: payload.toString("utf8"), signature });
    if (signature !== "stripe-signature-test") {
      throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "Stripe webhook signature is invalid.");
    }
    if (!this.webhookEvent) {
      throw new AppError(400, "INVALID_PAYMENT_CALLBACK", "Stripe webhook event is missing.");
    }
    return this.webhookEvent;
  }
}

export function defaultDeliveryAddress(
  overrides: Partial<DeliveryAddress> = {},
): DeliveryAddress {
  return {
    name: "Rahim Uddin",
    phone: "+8801711000000",
    address: "House 12, Road 5, Dhanmondi",
    city: "Dhaka",
    ...overrides,
  };
}

export function authGet(app: Express, jar: CookieJar, path: string): request.Test {
  return request(app).get(path).set("Cookie", cookieHeader(jar));
}

export function authPost(
  app: Express,
  jar: CookieJar,
  path: string,
  body: Record<string, unknown> = {},
): request.Test {
  return request(app).post(path).set("Cookie", cookieHeader(jar)).send(body);
}

export function authPatch(
  app: Express,
  jar: CookieJar,
  path: string,
  body: Record<string, unknown> = {},
): request.Test {
  return request(app).patch(path).set("Cookie", cookieHeader(jar)).send(body);
}

export function authDelete(app: Express, jar: CookieJar, path: string): request.Test {
  return request(app).delete(path).set("Cookie", cookieHeader(jar));
}

export interface CustomerContext {
  user: HydratedDocument<User>;
  jar: CookieJar;
}

/** Adds a product to the authenticated customer's cart and expects success. */
export async function addToCart(
  app: Express,
  jar: CookieJar,
  productId: string | { toString(): string },
  quantity = 1,
): Promise<request.Response> {
  return authPost(app, jar, "/api/cart/items", {
    productId: productId.toString(),
    quantity,
  }).expect(200);
}
