import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { z } from "zod";

import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import { IMAGE_FOLDERS, type ImageFolder, type ImageStorage } from "./image-storage.js";
import { isAllowedImageMime, matchesImageSignature, MAX_IMAGE_BYTES } from "./image-validation.js";

export interface UploadsRouterDeps {
  imageStorage: ImageStorage;
  /** Applied after authentication/authorization and before parsing the body. */
  uploadLimiter?: RequestHandler | null;
}

// A missing body (e.g. a non-multipart POST) is treated as an empty form so
// the route can answer with a precise IMAGE_REQUIRED / FORBIDDEN error instead
// of a generic validation failure.
const uploadBodySchema = z.preprocess(
  (value) => value ?? {},
  z.object({
    folder: z
      .enum(IMAGE_FOLDERS, { error: "Folder must be products, stores or avatars." })
      .default("products"),
  }),
);

const multipartParser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 3, parts: 4 },
  fileFilter(_req, file, callback) {
    if (isAllowedImageMime(file.mimetype)) {
      callback(null, true);
      return;
    }
    callback(new AppError(400, "UNSUPPORTED_IMAGE_TYPE", "Only JPEG, PNG and WebP images are allowed."));
  },
});

const parseSingleImage = multipartParser.single("image");

/** Adapts multer to our error envelope instead of throwing raw MulterErrors. */
function singleImageUpload(req: Request, res: Response, next: NextFunction): void {
  parseSingleImage(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }

    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        next(new AppError(413, "IMAGE_TOO_LARGE", "Images must be 5 MB or smaller."));
        return;
      }
      next(new AppError(400, "INVALID_UPLOAD", 'Send a single image in the "image" field.'));
      return;
    }

    next(error);
  });
}

export function createUploadsRouter(deps: UploadsRouterDeps): Router {
  const { imageStorage, uploadLimiter } = deps;
  const uploadsRouter = Router();

  uploadsRouter.post(
    "/image",
    requireAuth,
    requireRole("customer", "manager", "admin"),
    ...(uploadLimiter ? [uploadLimiter] : []),
    singleImageUpload,
    validate({ body: uploadBodySchema }),
    async (req, res) => {
      const { folder } = getValidated<{ folder: ImageFolder }>(req, "body");
      const user = req.user;

      if (!user) {
        throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
      }

      if (user.role === "customer" && folder !== "avatars") {
        throw new AppError(403, "FORBIDDEN", "Customers can only upload avatar images.");
      }

      const file = req.file;
      if (!file) {
        throw new AppError(400, "IMAGE_REQUIRED", 'Attach an image in the "image" field.');
      }

      if (!matchesImageSignature(file.buffer, file.mimetype)) {
        throw new AppError(
          400,
          "INVALID_IMAGE_FILE",
          "The file content does not match a supported image format.",
        );
      }

      if (!imageStorage.configured) {
        throw new AppError(503, "UPLOAD_NOT_CONFIGURED", "Image uploads are not configured on this server.");
      }

      const uploaded = await imageStorage.uploadImage({
        buffer: file.buffer,
        folder,
        filename: file.originalname,
        mimeType: file.mimetype,
      });

      sendSuccess(
        res,
        {
          image: {
            url: uploaded.url,
            publicId: uploaded.publicId,
            width: uploaded.width ?? null,
            height: uploaded.height ?? null,
            bytes: uploaded.bytes,
            format: uploaded.format ?? null,
            folder,
          },
        },
        201,
      );
    },
  );

  return uploadsRouter;
}
