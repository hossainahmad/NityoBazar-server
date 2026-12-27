import { v2 as cloudinary } from "cloudinary";

import { AppError } from "../../lib/app-error.js";

export const IMAGE_FOLDERS = ["products", "stores", "avatars"] as const;
export type ImageFolder = (typeof IMAGE_FOLDERS)[number];

export interface UploadImageInput {
  buffer: Buffer;
  folder: ImageFolder;
  filename?: string;
  mimeType?: string;
}

export interface UploadedImage {
  url: string;
  publicId: string;
  width?: number | null;
  height?: number | null;
  bytes: number;
  format?: string | null;
}

/**
 * Storage seam so routes can be tested with a fake and deployments without
 * Cloudinary credentials fail explicitly (503 UPLOAD_NOT_CONFIGURED).
 */
export interface ImageStorage {
  readonly configured: boolean;
  uploadImage(input: UploadImageInput): Promise<UploadedImage>;
}

export interface CloudinaryConfig {
  cloudName?: string;
  apiKey?: string;
  apiSecret?: string;
}

const CLOUDINARY_ROOT_FOLDER = "nityobazar";
const MAX_IMAGE_WIDTH = 1600;

export function createCloudinaryImageStorage(config: CloudinaryConfig): ImageStorage {
  const cloudName = config.cloudName?.trim();
  const apiKey = config.apiKey?.trim();
  const apiSecret = config.apiSecret?.trim();
  const configured = Boolean(cloudName && apiKey && apiSecret);

  return {
    configured,

    async uploadImage({ buffer, folder }: UploadImageInput): Promise<UploadedImage> {
      if (!configured) {
        throw new AppError(503, "UPLOAD_NOT_CONFIGURED", "Image uploads are not configured on this server.");
      }

      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
      });

      return new Promise<UploadedImage>((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
          {
            folder: `${CLOUDINARY_ROOT_FOLDER}/${folder}`,
            resource_type: "image",
            quality: "auto",
            fetch_format: "auto",
            transformation: [{ width: MAX_IMAGE_WIDTH, crop: "limit" }],
          },
          (error, result) => {
            if (error || !result) {
              reject(new AppError(502, "UPLOAD_FAILED", "The image could not be uploaded. Please try again."));
              return;
            }

            resolve({
              url: result.secure_url,
              publicId: result.public_id,
              width: result.width ?? null,
              height: result.height ?? null,
              bytes: result.bytes,
              format: result.format ?? null,
            });
          },
        );

        uploadStream.on("error", () => {
          reject(new AppError(502, "UPLOAD_FAILED", "The image could not be uploaded. Please try again."));
        });

        uploadStream.end(buffer);
      });
    },
  };
}
