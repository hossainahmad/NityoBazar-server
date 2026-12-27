import type { Response } from "express";

/** Pagination metadata attached to list responses. */
export type PaginationMeta = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type ResponseMeta = Record<string, unknown>;

/** Every API response uses this envelope so clients can handle results uniformly. */
export type ApiSuccess<T> = {
  success: true;
  data: T;
  meta?: ResponseMeta;
};

export type ApiFailure = {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

export function sendSuccess<T>(
  res: Response,
  data: T,
  statusCode = 200,
  meta?: ResponseMeta,
): Response<ApiSuccess<T>> {
  const body: ApiSuccess<T> = {
    success: true,
    data,
    ...(meta !== undefined ? { meta } : {}),
  };

  return res.status(statusCode).json(body);
}
