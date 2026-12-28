import { afterEach, describe, expect, it, vi } from "vitest";

import { AppError } from "../../src/lib/app-error.js";
import {
  parseGatewayAmountToPoisha,
} from "../../src/modules/payments/payment.service.js";
import {
  createSslCommerzGateway,
  sanitizeGatewayPayload,
  type SslCommerzInitInput,
} from "../../src/modules/payments/sslcommerz.gateway.js";

function fakeResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function initInput(overrides: Partial<SslCommerzInitInput> = {}): SslCommerzInitInput {
  return {
    paymentNumber: "PAY-ABCDEF123456",
    amount: 12050,
    customer: {
      name: "Ayesha Rahman",
      email: "ayesha@example.com",
      phone: "+8801711000000",
      address: "House 12, Road 5, Dhanmondi",
      city: "Dhaka",
    },
    productName: "NityoBazar order PAY-ABCDEF123456",
    successUrl: "http://localhost:4000/api/payments/sslcommerz/redirect/success?payment=PAY-ABCDEF123456",
    failUrl: "http://localhost:4000/api/payments/sslcommerz/redirect/fail?payment=PAY-ABCDEF123456",
    cancelUrl: "http://localhost:4000/api/payments/sslcommerz/redirect/cancel?payment=PAY-ABCDEF123456",
    ipnUrl: "http://localhost:4000/api/payments/sslcommerz/ipn",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SSLCommerz gateway client", () => {
  it("reports not configured and refuses network calls without credentials", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const gateway = createSslCommerzGateway({});

    expect(gateway.configured).toBe(false);
    const initError = await gateway.init(initInput()).catch((caught: unknown) => caught);
    expect(initError).toBeInstanceOf(AppError);
    expect(initError).toMatchObject({ statusCode: 503, code: "PAYMENT_NOT_CONFIGURED" });

    const validateError = await gateway.validate({ valId: "VAL-1" }).catch((caught: unknown) => caught);
    expect(validateError).toBeInstanceOf(AppError);
    expect(validateError).toMatchObject({ statusCode: 503, code: "PAYMENT_NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates a sandbox session using the documented form payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      fakeResponse({
        status: "SUCCESS",
        sessionkey: "session-1",
        redirectGatewayURL: "https://sandbox.sslcommerz.com/gwprocess/v4/redirect/session-1",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const gateway = createSslCommerzGateway({
      storeId: "test_store_id",
      storePassword: "test_store_password",
      sandbox: true,
    });

    expect(gateway.configured).toBe(true);
    const result = await gateway.init(initInput());

    expect(result).toEqual({
      redirectUrl: "https://sandbox.sslcommerz.com/gwprocess/v4/redirect/session-1",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sandbox.sslcommerz.com/gwprocess/v4/api.php");
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({ "Content-Type": "application/x-www-form-urlencoded" });
    expect(options.signal).toBeInstanceOf(AbortSignal);

    const params = new URLSearchParams(String(options.body));
    expect(Object.fromEntries(params.entries())).toMatchObject({
      store_id: "test_store_id",
      store_passwd: "test_store_password",
      total_amount: "120.50",
      currency: "BDT",
      tran_id: "PAY-ABCDEF123456",
      success_url: initInput().successUrl,
      fail_url: initInput().failUrl,
      cancel_url: initInput().cancelUrl,
      ipn_url: initInput().ipnUrl,
      shipping_method: "NO",
      product_name: "NityoBazar order PAY-ABCDEF123456",
      product_category: "Grocery",
      product_profile: "general",
      cus_name: "Ayesha Rahman",
      cus_email: "ayesha@example.com",
      cus_phone: "+8801711000000",
      cus_add1: "House 12, Road 5, Dhanmondi",
      cus_city: "Dhaka",
      cus_country: "Bangladesh",
    });
  });

  it("uses the live base URL when sandbox is disabled and falls back to Dhaka for a blank city", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      fakeResponse({
        status: "SUCCESS",
        redirectGatewayURL: "https://securepay.sslcommerz.com/gwprocess/v4/redirect/live-1",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const gateway = createSslCommerzGateway({
      storeId: "live_store",
      storePassword: "live_password",
      sandbox: false,
    });

    await gateway.init(initInput({ customer: { ...initInput().customer, city: "   " } }));

    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://securepay.sslcommerz.com/gwprocess/v4/api.php");
    const params = new URLSearchParams(String(options.body));
    expect(params.get("cus_city")).toBe("Dhaka");
  });

  it.each([
    ["a network error", () => Promise.reject(new Error("ECONNRESET")), "Payment gateway could not be reached."],
    [
      "a non-OK HTTP response",
      () => Promise.resolve(fakeResponse("upstream error", false)),
      "Payment gateway rejected the session request.",
    ],
    [
      "a non-JSON response",
      () => Promise.resolve(fakeResponse("<html>gateway maintenance</html>")),
      "Payment gateway returned an unexpected response.",
    ],
    [
      "a FAILED status",
      () => Promise.resolve(fakeResponse({ status: "FAILED" })),
      "Payment gateway did not return a redirect URL.",
    ],
    [
      "a missing redirect URL",
      () => Promise.resolve(fakeResponse({ status: "SUCCESS" })),
      "Payment gateway did not return a redirect URL.",
    ],
    [
      "a non-http redirect URL",
      () =>
        Promise.resolve(
          fakeResponse({ status: "SUCCESS", redirectGatewayURL: "javascript:alert(1)" }),
        ),
      "Payment gateway returned an invalid redirect URL.",
    ],
  ])("surfaces %s during init as an error", async (_label, response, message) => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(response));
    const gateway = createSslCommerzGateway({
      storeId: "store",
      storePassword: "password",
    });

    await expect(gateway.init(initInput())).rejects.toThrow(message);
  });

  it("validates a transaction through the validator API and sanitizes the stored payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      fakeResponse({
        status: "VALID",
        tran_id: "PAY-ABCDEF123456",
        amount: "120.50",
        currency: "BDT",
        bank_tran_id: "BANK-123",
        val_id: "VAL-123",
        store_id: "store-id-secret",
        store_passwd: "store-pass-secret",
        password: "never-store",
        card_no: "4111111111111111",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const gateway = createSslCommerzGateway({
      storeId: "test_store_id",
      storePassword: "test_store_password",
    });

    const result = await gateway.validate({ valId: "VAL-123" });

    expect(result).toEqual({
      status: "VALID",
      tranId: "PAY-ABCDEF123456",
      amount: "120.50",
      currency: "BDT",
      bankTranId: "BANK-123",
      valId: "VAL-123",
      raw: {
        status: "VALID",
        tran_id: "PAY-ABCDEF123456",
        amount: "120.50",
        currency: "BDT",
        bank_tran_id: "BANK-123",
        val_id: "VAL-123",
        card_no: "4111111111111111",
      },
    });
    expect(JSON.stringify(result.raw)).not.toContain("secret");
    expect(JSON.stringify(result.raw)).not.toContain("test_store_password");

    const call = fetchMock.mock.calls[0] as unknown as [URL | string, RequestInit];
    const url = new URL(String(call[0]));
    expect(url.origin).toBe("https://sandbox.sslcommerz.com");
    expect(url.pathname).toBe("/validator/api/validationserverAPI.php");
    expect(url.searchParams.get("val_id")).toBe("VAL-123");
    expect(url.searchParams.get("store_id")).toBe("test_store_id");
    expect(url.searchParams.get("store_passwd")).toBe("test_store_password");
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.get("v")).toBe("1");
    expect(call[1].method).toBe("GET");
  });

  it.each([
    [
      "a network error",
      () => Promise.reject(new Error("ECONNRESET")),
      "Payment gateway could not be reached.",
    ],
    [
      "a non-OK HTTP response",
      () => Promise.resolve(fakeResponse("bad gateway", false)),
      "Payment gateway validation request failed.",
    ],
    [
      "a non-JSON response",
      () => Promise.resolve(fakeResponse("not json")),
      "Payment gateway returned an unexpected response.",
    ],
  ])("surfaces %s during validation", async (_label, response, message) => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(response));
    const gateway = createSslCommerzGateway({
      storeId: "store",
      storePassword: "password",
    });

    await expect(gateway.validate({ valId: "VAL-1" })).rejects.toThrow(message);
  });
});

describe("sanitizeGatewayPayload", () => {
  it("strips credential-like keys, truncates long values and bounds size", () => {
    const longString = "x".repeat(400);
    const manyKeys = Object.fromEntries(
      Array.from({ length: 80 }, (_, index) => [`field_${index}`, index]),
    );
    const sanitized = sanitizeGatewayPayload({
      status: "VALID",
      store_id: "secret-store",
      store_passwd: "secret-pass",
      password: "secret-password",
      api_secret: "secret-api",
      long: longString,
      nested: {
        password: "nested-secret",
        kept: "yes",
      },
      list: [1, "text", { deep: true }, "y".repeat(400)],
      ...manyKeys,
    });

    expect(sanitized.status).toBe("VALID");
    expect(sanitized.long).toHaveLength(300);
    expect(sanitized).not.toHaveProperty("store_id");
    expect(sanitized).not.toHaveProperty("store_passwd");
    expect(sanitized).not.toHaveProperty("password");
    expect(sanitized).not.toHaveProperty("api_secret");
    expect(sanitized.nested).toEqual({ kept: "yes" });
    expect(sanitized.list).toEqual([1, "text", "", "y".repeat(300)]);
    expect(Object.keys(sanitized).length).toBeLessThanOrEqual(60);
    expect(JSON.stringify(sanitized)).not.toContain("secret");
    expect(sanitizeGatewayPayload("not-an-object")).toEqual({});
    expect(sanitizeGatewayPayload(null)).toEqual({});
    expect(sanitizeGatewayPayload([1, 2, 3])).toEqual({});
  });
});

describe("parseGatewayAmountToPoisha", () => {
  it.each([
    ["120.50", 12050],
    ["220", 22000],
    ["220.5", 22050],
    ["0.01", 1],
    [" 10.00 ", 1000],
    [120.5, 12050],
    [0, 0],
  ])("parses %p into %p poisha", (value, expected) => {
    expect(parseGatewayAmountToPoisha(value)).toBe(expected);
  });

  it.each([
    ["120.999"],
    ["-1"],
    ["abc"],
    [""],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [-5],
    [null],
    [undefined],
  ])("rejects invalid amount %p", (value) => {
    expect(
      parseGatewayAmountToPoisha(value as string | number | null),
    ).toBeNull();
  });
});
