import type { Express } from "express";
import type { HydratedDocument } from "mongoose";
import request, { type Response } from "supertest";

import { hashPassword } from "../../src/lib/password.js";
import {
  UserModel,
  type AuthProvider,
  type User,
  type UserRole,
  type UserStatus,
} from "../../src/modules/users/user.model.js";

export const DEFAULT_PASSWORD = "Password1";

export type CookieJar = Record<string, string>;

export function readSetCookies(response: Response): string[] {
  const header = response.headers["set-cookie"];
  if (!header) return [];
  return Array.isArray(header) ? header : [header];
}

/** Extracts name → value pairs from Set-Cookie headers (ignores attributes). */
export function toCookieJar(response: Response): CookieJar {
  const jar: CookieJar = {};

  for (const line of readSetCookies(response)) {
    const [pair] = line.split(";");
    if (!pair) continue;
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    jar[pair.slice(0, separator).trim()] = decodeURIComponent(pair.slice(separator + 1).trim());
  }

  return jar;
}

export function cookieHeader(jar: CookieJar): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("; ");
}

/** Overload: a single cookie header `name=value` for tests that target one cookie. */
export function cookiePair(name: string, value: string): string {
  return `${name}=${encodeURIComponent(value)}`;
}

export function requireCookie(jar: CookieJar, name: string): string {
  const value = jar[name];
  if (!value) {
    throw new Error(`Expected cookie "${name}" to be set. Present: ${Object.keys(jar).join(", ") || "(none)"}`);
  }
  return value;
}

export function findSetCookie(response: Response, name: string): string | undefined {
  return readSetCookies(response).find((line) => line.startsWith(`${name}=`));
}

export interface RegisterOverrides {
  name?: string;
  email?: string;
  password?: string;
  role?: "customer" | "manager" | "admin";
  photoUrl?: string;
}

export function registerRequest(app: Express, overrides: RegisterOverrides = {}): request.Test {
  const payload = {
    name: "Test Customer",
    email: "customer@example.com",
    password: DEFAULT_PASSWORD,
    ...overrides,
  };
  return request(app).post("/api/auth/register").send(payload);
}

export function loginRequest(app: Express, email: string, password: string = DEFAULT_PASSWORD): request.Test {
  return request(app).post("/api/auth/login").send({ email, password });
}

export interface DirectUserInput {
  name?: string;
  email: string;
  /** Pass null to create a password-less (OAuth-only) account. */
  password?: string | null;
  role?: UserRole;
  status?: UserStatus;
  provider?: AuthProvider;
  googleId?: string;
  photoUrl?: string | null;
  tokenVersion?: number;
}

export async function createUserDirect(input: DirectUserInput): Promise<HydratedDocument<User>> {
  const password = input.password === null ? null : (input.password ?? DEFAULT_PASSWORD);
  const passwordHash = password === null ? null : await hashPassword(password);

  return UserModel.create({
    name: input.name ?? "Direct User",
    email: input.email.toLowerCase(),
    passwordHash,
    role: input.role ?? "customer",
    status: input.status ?? "active",
    provider: input.provider ?? "local",
    ...(input.googleId !== undefined ? { googleId: input.googleId } : {}),
    photoUrl: input.photoUrl ?? null,
    tokenVersion: input.tokenVersion ?? 0,
  });
}

/** Creates an active user with a known password and logs them in through the API. */
export async function createUserWithSession(
  app: Express,
  input: DirectUserInput,
): Promise<{ user: HydratedDocument<User>; cookies: CookieJar }> {
  const user = await createUserDirect(input);
  const response = await loginRequest(app, user.email, input.password ?? DEFAULT_PASSWORD).expect(200);
  return { user, cookies: toCookieJar(response) };
}
