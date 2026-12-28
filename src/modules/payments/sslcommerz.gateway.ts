import { AppError } from "../../lib/app-error.js";

export interface SslCommerzConfig {
  storeId?: string;
  storePassword?: string;
  sandbox?: boolean;
}

export interface SslCommerzInitCustomer {
  name: string;
  email: string;
  phone: string;
  address: string;
  city?: string | null;
}

export interface SslCommerzInitInput {
  paymentNumber: string;
  /** Integer poisha; converted to BDT decimal for the gateway. */
  amount: number;
  customer: SslCommerzInitCustomer;
  productName: string;
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
  ipnUrl: string;
}

export interface SslCommerzInitResult {
  redirectUrl: string;
}

export interface SslCommerzValidationResult {
  status: string;
  tranId: string | null;
  amount: string | number | null;
  currency: string | null;
  bankTranId: string | null;
  valId: string | null;
  /** Sanitized gateway response subset (never contains credentials). */
  raw: Record<string, unknown>;
}

/**
 * Payment gateway seam. Routes depend on this interface so tests can inject a
 * deterministic fake; the real implementation calls SSLCommerz's server API.
 */
export interface SslCommerzGateway {
  readonly configured: boolean;
  init(input: SslCommerzInitInput): Promise<SslCommerzInitResult>;
  validate(input: { valId: string }): Promise<SslCommerzValidationResult>;
}

const SANDBOX_BASE = "https://sandbox.sslcommerz.com";
const LIVE_BASE = "https://securepay.sslcommerz.com";
const INIT_PATH = "/gwprocess/v4/api.php";
const VALIDATE_PATH = "/validator/api/validationserverAPI.php";
const GATEWAY_TIMEOUT_MS = 15_000;
const SENSITIVE_KEY_PATTERN = /pass(word)?|secret|store_id|store_passwd/i;

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/** Keeps the stored validation payload small and strips credential-like keys. */
export function sanitizeGatewayPayload(value: unknown, depth = 0): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};

  const result: Record<string, unknown> = {};
  let count = 0;

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 60) break;
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;

    if (typeof entry === "string") {
      result[key] = truncate(entry, 300);
    } else if (typeof entry === "number" || typeof entry === "boolean" || entry === null) {
      result[key] = entry;
    } else if (depth < 1 && typeof entry === "object" && !Array.isArray(entry)) {
      result[key] = sanitizeGatewayPayload(entry, depth + 1);
    } else if (Array.isArray(entry) && depth < 1) {
      result[key] = entry
        .slice(0, 20)
        .map((item) =>
          typeof item === "string"
            ? truncate(item, 300)
            : typeof item === "number" || typeof item === "boolean"
              ? item
              : "",
        );
    }
    count += 1;
  }

  return result;
}

async function parseJsonResponse(response: Response): Promise<Record<string, unknown>> {
  // Read as text first so non-JSON gateway error pages do not throw an opaque error.
  const text = await response.text();
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to generic error below
  }
  throw new Error("Payment gateway returned an unexpected response.");
}

export function createSslCommerzGateway(config: SslCommerzConfig): SslCommerzGateway {
  const storeId = config.storeId?.trim();
  const storePassword = config.storePassword?.trim();
  const configured = Boolean(storeId && storePassword);
  const base = config.sandbox === false ? LIVE_BASE : SANDBOX_BASE;

  return {
    configured,

    async init(input: SslCommerzInitInput): Promise<SslCommerzInitResult> {
      if (!configured || !storeId || !storePassword) {
        throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Online payments are not configured on this server.");
      }

      const body = new URLSearchParams({
        store_id: storeId,
        store_passwd: storePassword,
        total_amount: (input.amount / 100).toFixed(2),
        currency: "BDT",
        tran_id: input.paymentNumber,
        success_url: input.successUrl,
        fail_url: input.failUrl,
        cancel_url: input.cancelUrl,
        ipn_url: input.ipnUrl,
        shipping_method: "NO",
        product_name: input.productName,
        product_category: "Grocery",
        product_profile: "general",
        cus_name: input.customer.name,
        cus_email: input.customer.email,
        cus_phone: input.customer.phone,
        cus_add1: input.customer.address,
        cus_city: input.customer.city?.trim() || "Dhaka",
        cus_country: "Bangladesh",
        num_of_item: "1",
      });

      let response: Response;
      try {
        response = await fetch(`${base}${INIT_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
          signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
        });
      } catch {
        throw new Error("Payment gateway could not be reached.");
      }

      if (!response.ok) {
        throw new Error("Payment gateway rejected the session request.");
      }

      const payload = await parseJsonResponse(response);
      const redirectUrl = payload.redirectGatewayURL;
      if (payload.status !== "SUCCESS" || typeof redirectUrl !== "string") {
        throw new Error("Payment gateway did not return a redirect URL.");
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(redirectUrl);
      } catch {
        throw new Error("Payment gateway returned an invalid redirect URL.");
      }
      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        throw new Error("Payment gateway returned an invalid redirect URL.");
      }

      return { redirectUrl: parsedUrl.toString() };
    },

    async validate({ valId }: { valId: string }): Promise<SslCommerzValidationResult> {
      if (!configured || !storeId || !storePassword) {
        throw new AppError(503, "PAYMENT_NOT_CONFIGURED", "Online payments are not configured on this server.");
      }

      const url = new URL(`${base}${VALIDATE_PATH}`);
      url.searchParams.set("val_id", valId);
      url.searchParams.set("store_id", storeId);
      url.searchParams.set("store_passwd", storePassword);
      url.searchParams.set("format", "json");
      url.searchParams.set("v", "1");

      let response: Response;
      try {
        response = await fetch(url, {
          method: "GET",
          signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
        });
      } catch {
        throw new Error("Payment gateway could not be reached.");
      }

      if (!response.ok) {
        throw new Error("Payment gateway validation request failed.");
      }

      const payload = await parseJsonResponse(response);
      const status = typeof payload.status === "string" ? payload.status : "UNKNOWN";
      const amountValue = payload.amount;
      const amount =
        typeof amountValue === "string" || typeof amountValue === "number" ? amountValue : null;

      return {
        status,
        tranId: typeof payload.tran_id === "string" ? payload.tran_id : null,
        amount,
        currency: typeof payload.currency === "string" ? payload.currency : null,
        bankTranId: typeof payload.bank_tran_id === "string" ? payload.bank_tran_id : null,
        valId: typeof payload.val_id === "string" ? payload.val_id : null,
        raw: sanitizeGatewayPayload(payload),
      };
    },
  };
}
