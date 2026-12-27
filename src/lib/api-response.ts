import type { Response } from "express";

/** Every API response uses this envelope so clients can handle results uniformly. */
export type ApiSuccess<T> = {
  success: true;
  data: T;
};

export type ApiFailure = {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

export function sendSuccess<T>(res: Response, data: T, statusCode = 200): Response<ApiSuccess<T>> {
  return res.status(statusCode).json({ success: true, data } satisfies ApiSuccess<T>);
}
