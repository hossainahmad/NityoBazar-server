import bcrypt from "bcryptjs";

import { env } from "../config/env.js";

/** Hashes a plaintext password with the configured bcrypt cost (default 12). */
export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, env.BCRYPT_ROUNDS);
}

/** Constant-time comparison of a plaintext password against a bcrypt hash. */
export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

let dummyHashPromise: Promise<string> | undefined;

/**
 * A real bcrypt hash to compare against when the submitted email does not
 * exist, so login response time does not reveal whether an account exists.
 */
export function getDummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= bcrypt.hash("nityobazar-timing-equalization-dummy", env.BCRYPT_ROUNDS);
  return dummyHashPromise;
}
