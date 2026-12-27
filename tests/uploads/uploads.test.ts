import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { AppError } from "../../src/lib/app-error.js";
import {
  createCloudinaryImageStorage,
  type ImageStorage,
  type UploadImageInput,
  type UploadedImage,
} from "../../src/modules/uploads/image-storage.js";
import {
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_IMAGE_BYTES,
  detectImageMime,
  isAllowedImageMime,
  matchesImageSignature,
} from "../../src/modules/uploads/image-validation.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import { cookieHeader, createUserWithSession, type CookieJar } from "../helpers/auth.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from("WEBPVP8 "),
  Buffer.alloc(8),
]);
const GIF_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");

class FakeImageStorage implements ImageStorage {
  readonly configured: boolean;
  readonly calls: UploadImageInput[] = [];
  error: Error | null = null;

  constructor(configured = true) {
    this.configured = configured;
  }

  async uploadImage(input: UploadImageInput): Promise<UploadedImage> {
    this.calls.push(input);
    if (this.error) throw this.error;

    return {
      url: `https://res.cloudinary.com/demo/image/upload/v1/nityobazar/${input.folder}/sample.jpg`,
      publicId: `nityobazar/${input.folder}/sample`,
      width: 800,
      height: 600,
      bytes: input.buffer.length,
      format: "jpg",
    };
  }
}

interface UploadOptions {
  folder?: string;
  field?: string;
  filename?: string;
  contentType?: string;
}

function uploadRequest(
  app: Express,
  jar: CookieJar | null,
  buffer: Buffer | null,
  options: UploadOptions = {},
): request.Test {
  const req = request(app).post("/api/uploads/image");
  if (jar) req.set("Cookie", cookieHeader(jar));
  if (options.folder !== undefined) req.field("folder", options.folder);
  if (buffer !== null) {
    req.attach(options.field ?? "image", buffer, {
      filename: options.filename ?? "sample.jpg",
      contentType: options.contentType ?? "image/jpeg",
    });
  }
  return req;
}

describe("image signature validation", () => {
  it("detects JPEG, PNG and WebP from magic bytes", () => {
    expect(detectImageMime(JPEG_BYTES)).toBe("image/jpeg");
    expect(detectImageMime(PNG_BYTES)).toBe("image/png");
    expect(detectImageMime(WEBP_BYTES)).toBe("image/webp");
    expect(detectImageMime(GIF_BYTES)).toBeNull();
    expect(detectImageMime(Buffer.from("plain text pretending to be an image"))).toBeNull();
    expect(detectImageMime(Buffer.alloc(0))).toBeNull();
    expect(detectImageMime(Buffer.from([0xff, 0xd8]))).toBeNull();
  });

  it("accepts only matching declared MIME types", () => {
    expect(matchesImageSignature(JPEG_BYTES, "image/jpeg")).toBe(true);
    expect(matchesImageSignature(PNG_BYTES, "image/png")).toBe(true);
    expect(matchesImageSignature(WEBP_BYTES, "image/webp")).toBe(true);

    expect(matchesImageSignature(JPEG_BYTES, "image/png")).toBe(false);
    expect(matchesImageSignature(PNG_BYTES, "image/jpeg")).toBe(false);
    expect(matchesImageSignature(WEBP_BYTES, "image/jpeg")).toBe(false);
    expect(matchesImageSignature(JPEG_BYTES, "image/gif")).toBe(false);

    // A file starting with the right bytes but truncated before the full signature is rejected.
    expect(matchesImageSignature(WEBP_BYTES.subarray(0, 11), "image/webp")).toBe(false);
    expect(matchesImageSignature(Buffer.from("RIFF\0\0\0\0WAVEfmt "), "image/webp")).toBe(false);
    expect(matchesImageSignature(PNG_BYTES.subarray(0, 7), "image/png")).toBe(false);
  });

  it("allows only JPEG, PNG and WebP MIME types", () => {
    expect(ALLOWED_IMAGE_MIME_TYPES).toEqual(["image/jpeg", "image/png", "image/webp"]);
    for (const mime of ALLOWED_IMAGE_MIME_TYPES) {
      expect(isAllowedImageMime(mime)).toBe(true);
    }
    for (const mime of ["image/gif", "image/svg+xml", "image/bmp", "application/pdf", "text/plain", ""]) {
      expect(isAllowedImageMime(mime)).toBe(false);
    }
    expect(MAX_IMAGE_BYTES).toBe(5 * 1024 * 1024);
  });
});

describe("Cloudinary image storage", () => {
  it("is unconfigured unless all three credentials are present and never fakes an upload", async () => {
    const empty = createCloudinaryImageStorage({});
    const partial = createCloudinaryImageStorage({ cloudName: "demo", apiKey: "key", apiSecret: "  " });

    expect(empty.configured).toBe(false);
    expect(partial.configured).toBe(false);
    await expect(empty.uploadImage({ buffer: JPEG_BYTES, folder: "products" })).rejects.toMatchObject({
      statusCode: 503,
      code: "UPLOAD_NOT_CONFIGURED",
      message: "Image uploads are not configured on this server.",
    });
    await expect(partial.uploadImage({ buffer: JPEG_BYTES, folder: "avatars" })).rejects.toMatchObject({
      statusCode: 503,
      code: "UPLOAD_NOT_CONFIGURED",
    });
  });

  it("reports configured when cloud name, key and secret are all provided", () => {
    const storage = createCloudinaryImageStorage({ cloudName: "demo", apiKey: "key", apiSecret: "secret" });
    expect(storage.configured).toBe(true);
  });
});

describe("POST /api/uploads/image", () => {
  let storage: FakeImageStorage;
  let app: Express;
  let managerJar: CookieJar;
  let customerJar: CookieJar;
  let adminJar: CookieJar;

  beforeAll(async () => {
    await connectTestDatabase("uploads");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    storage = new FakeImageStorage();
    app = createApp({ imageStorage: storage });

    managerJar = (
      await createUserWithSession(app, { name: "Store Manager", email: "manager@example.com", role: "manager" })
    ).cookies;
    customerJar = (
      await createUserWithSession(app, { name: "Regular Customer", email: "customer@example.com" })
    ).cookies;
    adminJar = (
      await createUserWithSession(app, { name: "Platform Admin", email: "admin@example.com", role: "admin" })
    ).cookies;
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("authentication and folder permissions", () => {
    it("requires authentication before reading the upload", async () => {
      const response = await uploadRequest(app, null, JPEG_BYTES, { folder: "products" }).expect(401);

      expect(response.body).toEqual({
        success: false,
        error: { code: "UNAUTHENTICATED", message: "Authentication is required." },
      });
      expect(storage.calls).toHaveLength(0);
    });

    it("rejects invalid or deactivated sessions", async () => {
      const deactivated = await createUserWithSession(app, {
        email: "deactivated@example.com",
        role: "manager",
      });
      await UserModel.updateOne({ email: "deactivated@example.com" }, { $set: { tokenVersion: 99 } });

      const response = await uploadRequest(app, deactivated.cookies, JPEG_BYTES).expect(401);
      expect(response.body.error.code).toBe("INVALID_ACCESS_TOKEN");
    });

    it("lets a customer upload an avatar to the avatars folder", async () => {
      const response = await uploadRequest(app, customerJar, PNG_BYTES, {
        folder: "avatars",
        filename: "my-avatar.png",
        contentType: "image/png",
      }).expect(201);

      expect(response.body).toEqual({
        success: true,
        data: {
          image: {
            url: "https://res.cloudinary.com/demo/image/upload/v1/nityobazar/avatars/sample.jpg",
            publicId: "nityobazar/avatars/sample",
            width: 800,
            height: 600,
            bytes: PNG_BYTES.length,
            format: "jpg",
            folder: "avatars",
          },
        },
      });
      expect(storage.calls).toHaveLength(1);
      const call = storage.calls[0];
      expect(call?.folder).toBe("avatars");
      expect(call?.filename).toBe("my-avatar.png");
      expect(call?.mimeType).toBe("image/png");
      expect(call?.buffer.equals(PNG_BYTES)).toBe(true);
    });

    it.each([
      ["the default products folder", undefined],
      ["the products folder explicitly", "products"],
      ["the stores folder", "stores"],
    ])("forbids a customer from uploading to %s", async (_label, folder) => {
      const response = await uploadRequest(app, customerJar, JPEG_BYTES, {
        ...(folder !== undefined ? { folder } : {}),
      }).expect(403);

      expect(response.body).toEqual({
        success: false,
        error: { code: "FORBIDDEN", message: "Customers can only upload avatar images." },
      });
      expect(storage.calls).toHaveLength(0);
    });

    it("lets a manager upload to products (default), stores and avatars", async () => {
      const productUpload = await uploadRequest(app, managerJar, JPEG_BYTES).expect(201);
      expect(productUpload.body.data.image.folder).toBe("products");

      const storeUpload = await uploadRequest(app, managerJar, WEBP_BYTES, {
        folder: "stores",
        filename: "store-front.webp",
        contentType: "image/webp",
      }).expect(201);
      expect(storeUpload.body.data.image.folder).toBe("stores");

      const avatarUpload = await uploadRequest(app, managerJar, PNG_BYTES, {
        folder: "avatars",
        filename: "manager.png",
        contentType: "image/png",
      }).expect(201);
      expect(avatarUpload.body.data.image.folder).toBe("avatars");

      expect(storage.calls.map((call) => call.folder)).toEqual(["products", "stores", "avatars"]);
      expect(storage.calls.map((call) => call.mimeType)).toEqual(["image/jpeg", "image/webp", "image/png"]);
    });

    it("lets an administrator upload to the products folder", async () => {
      const response = await uploadRequest(app, adminJar, JPEG_BYTES, { folder: "products" }).expect(201);
      expect(response.body.data.image.folder).toBe("products");
      expect(storage.calls).toHaveLength(1);
    });
  });

  describe("file and folder validation", () => {
    it("returns 400 IMAGE_REQUIRED when no file is attached", async () => {
      const withFolder = await uploadRequest(app, customerJar, null, { folder: "avatars" }).expect(400);
      expect(withFolder.body).toEqual({
        success: false,
        error: { code: "IMAGE_REQUIRED", message: 'Attach an image in the "image" field.' },
      });

      // Completely empty multipart form (customer defaults to products → folder check).
      const emptyMultipart = await uploadRequest(app, customerJar, null).expect(403);
      expect(emptyMultipart.body.error.code).toBe("FORBIDDEN");

      // A manager with an empty form passes the folder check and hits IMAGE_REQUIRED.
      const managerEmpty = await uploadRequest(app, managerJar, null).expect(400);
      expect(managerEmpty.body.error.code).toBe("IMAGE_REQUIRED");

      // Non-multipart requests are treated as an empty form as well.
      const noBody = await request(app).post("/api/uploads/image").set("Cookie", cookieHeader(managerJar)).expect(400);
      expect(noBody.body).toEqual({
        success: false,
        error: { code: "IMAGE_REQUIRED", message: 'Attach an image in the "image" field.' },
      });

      expect(storage.calls).toHaveLength(0);
    });

    it.each([
      ["image/gif", GIF_BYTES, "anim.gif"],
      ["image/svg+xml", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "vector.svg"],
      ["image/bmp", Buffer.from("BM\x00\x00\x00\x00"), "bitmap.bmp"],
      ["application/pdf", Buffer.from("%PDF-1.7"), "document.pdf"],
      ["text/plain", Buffer.from("just text"), "notes.txt"],
    ])("rejects declared MIME type %s with 400 UNSUPPORTED_IMAGE_TYPE", async (contentType, buffer, filename) => {
      const response = await uploadRequest(app, managerJar, buffer, { contentType, filename }).expect(400);

      expect(response.body).toEqual({
        success: false,
        error: {
          code: "UNSUPPORTED_IMAGE_TYPE",
          message: "Only JPEG, PNG and WebP images are allowed.",
        },
      });
      expect(storage.calls).toHaveLength(0);
    });

    it("rejects files whose real bytes do not match the declared image type", async () => {
      const jpegAsPng = await uploadRequest(app, managerJar, JPEG_BYTES, {
        filename: "fake.png",
        contentType: "image/png",
      }).expect(400);
      expect(jpegAsPng.body).toEqual({
        success: false,
        error: {
          code: "INVALID_IMAGE_FILE",
          message: "The file content does not match a supported image format.",
        },
      });

      const textAsJpeg = await uploadRequest(app, managerJar, Buffer.from("this is not a jpeg"), {
        filename: "fake.jpg",
        contentType: "image/jpeg",
      }).expect(400);
      expect(textAsJpeg.body.error.code).toBe("INVALID_IMAGE_FILE");

      const gifBytesAsJpeg = await uploadRequest(app, managerJar, GIF_BYTES, {
        filename: "sneaky.gif",
        contentType: "image/jpeg",
      }).expect(400);
      expect(gifBytesAsJpeg.body.error.code).toBe("INVALID_IMAGE_FILE");

      const pngAsWebp = await uploadRequest(app, managerJar, PNG_BYTES, {
        filename: "fake.webp",
        contentType: "image/webp",
      }).expect(400);
      expect(pngAsWebp.body.error.code).toBe("INVALID_IMAGE_FILE");

      expect(storage.calls).toHaveLength(0);
    });

    it("rejects files larger than 5 MB with 413 IMAGE_TOO_LARGE", async () => {
      const oversized = Buffer.concat([JPEG_BYTES, Buffer.alloc(MAX_IMAGE_BYTES)]);

      const response = await uploadRequest(app, managerJar, oversized, {
        filename: "huge.jpg",
        contentType: "image/jpeg",
      }).expect(413);

      expect(response.body).toEqual({
        success: false,
        error: { code: "IMAGE_TOO_LARGE", message: "Images must be 5 MB or smaller." },
      });
      expect(storage.calls).toHaveLength(0);
    });

    it("rejects a file sent under the wrong field name with 400 INVALID_UPLOAD", async () => {
      const response = await uploadRequest(app, managerJar, JPEG_BYTES, { field: "file" }).expect(400);

      expect(response.body).toEqual({
        success: false,
        error: {
          code: "INVALID_UPLOAD",
          message: 'Send a single image in the "image" field.',
        },
      });
      expect(storage.calls).toHaveLength(0);
    });

    it("rejects more than one attached file with 400 INVALID_UPLOAD", async () => {
      const response = await request(app)
        .post("/api/uploads/image")
        .set("Cookie", cookieHeader(managerJar))
        .field("folder", "products")
        .attach("image", JPEG_BYTES, { filename: "one.jpg", contentType: "image/jpeg" })
        .attach("image", JPEG_BYTES, { filename: "two.jpg", contentType: "image/jpeg" })
        .expect(400);

      expect(response.body.error.code).toBe("INVALID_UPLOAD");
      expect(storage.calls).toHaveLength(0);
    });

    it.each(["banners", "PRODUCTS", ""])("rejects invalid folder %j with 422 VALIDATION_ERROR", async (folder) => {
      const response = await uploadRequest(app, managerJar, JPEG_BYTES, { folder }).expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.details.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "folder" })]),
      );
      expect(storage.calls).toHaveLength(0);
    });

    it("reports 503 UPLOAD_NOT_CONFIGURED when storage is unconfigured and does not call it", async () => {
      const unconfiguredStorage = new FakeImageStorage(false);
      const unconfiguredApp = createApp({ imageStorage: unconfiguredStorage });

      const response = await uploadRequest(unconfiguredApp, managerJar, JPEG_BYTES, { folder: "products" }).expect(503);

      expect(response.body).toEqual({
        success: false,
        error: {
          code: "UPLOAD_NOT_CONFIGURED",
          message: "Image uploads are not configured on this server.",
        },
      });
      expect(unconfiguredStorage.calls).toHaveLength(0);
    });

    it("uses the default (unconfigured) storage when the app is built without overrides", async () => {
      const defaultApp = createApp();

      const response = await uploadRequest(defaultApp, managerJar, JPEG_BYTES, { folder: "products" }).expect(503);

      expect(response.body.error.code).toBe("UPLOAD_NOT_CONFIGURED");
    });

    it("maps storage failures to 502 UPLOAD_FAILED without leaking internals", async () => {
      storage.error = new AppError(502, "UPLOAD_FAILED", "The image could not be uploaded. Please try again.");

      const response = await uploadRequest(app, managerJar, JPEG_BYTES).expect(502);

      expect(response.body).toEqual({
        success: false,
        error: { code: "UPLOAD_FAILED", message: "The image could not be uploaded. Please try again." },
      });
      expect(storage.calls).toHaveLength(1);
    });

    it("turns an unexpected storage exception into a generic 500", async () => {
      storage.error = new Error("cloudinary secret stack trace with api_key=12345");

      const response = await uploadRequest(app, managerJar, JPEG_BYTES).expect(500);

      expect(response.body).toEqual({
        success: false,
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Something went wrong on our side. Please try again.",
        },
      });
      expect(JSON.stringify(response.body)).not.toContain("cloudinary");
      expect(JSON.stringify(response.body)).not.toContain("api_key");
    });
  });

  describe("upload rate limiting", () => {
    it("limits only authenticated upload attempts and returns the standard 429 envelope", async () => {
      const limitedStorage = new FakeImageStorage();
      const limitedApp = createApp({
        imageStorage: limitedStorage,
        rateLimits: {
          global: false,
          auth: false,
          upload: { windowMs: 60_000, limit: 1 },
        },
      });

      // Unauthenticated requests are rejected before the limiter and never consume quota.
      await uploadRequest(limitedApp, null, JPEG_BYTES).expect(401);
      await uploadRequest(limitedApp, null, JPEG_BYTES).expect(401);

      const first = await uploadRequest(limitedApp, managerJar, JPEG_BYTES).expect(201);
      expect(first.headers["ratelimit-policy"]).toBeDefined();
      expect(limitedStorage.calls).toHaveLength(1);

      const second = await uploadRequest(limitedApp, managerJar, JPEG_BYTES).expect(429);
      expect(second.body).toEqual({
        success: false,
        error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." },
      });
      expect(second.headers["ratelimit-policy"]).toBeDefined();
      expect(limitedStorage.calls).toHaveLength(1);
    });

    it("throttles authenticated upload attempts before parsing, even when the folder is forbidden", async () => {
      const limitedStorage = new FakeImageStorage();
      const limitedApp = createApp({
        imageStorage: limitedStorage,
        rateLimits: {
          global: false,
          auth: false,
          upload: { windowMs: 60_000, limit: 1 },
        },
      });

      // The customer's request passes authentication, consumes the single slot
      // and is then rejected by the folder permission check.
      const forbidden = await uploadRequest(limitedApp, customerJar, JPEG_BYTES).expect(403);
      expect(forbidden.body.error.code).toBe("FORBIDDEN");

      const throttled = await uploadRequest(limitedApp, customerJar, JPEG_BYTES).expect(429);
      expect(throttled.body.error.code).toBe("RATE_LIMITED");
      expect(limitedStorage.calls).toHaveLength(0);
    });
  });
});
