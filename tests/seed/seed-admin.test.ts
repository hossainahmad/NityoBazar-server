import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import mongoose from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { AppError } from "../../src/lib/app-error.js";
import { hashPassword, verifyPassword } from "../../src/lib/password.js";
import { SessionModel } from "../../src/modules/auth/session.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import { parseSeedAdminEnv, seedAdmin, type SeedAdminInput } from "../../src/seed/seed-admin.service.js";
import {
  cookiePair,
  createUserDirect,
  loginRequest,
  requireCookie,
  toCookieJar,
} from "../helpers/auth.js";
import { injectMongoUri } from "../helpers/context.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const app = createApp();

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repoRoot = resolve(serverRoot, "..");
const tsxCli = resolve(repoRoot, "node_modules/tsx/dist/cli.mjs");
const seedScript = resolve(serverRoot, "src/seed/seed-admin.ts");

const VALID_SEED_ENV = {
  ADMIN_EMAIL: "seed.admin@example.com",
  ADMIN_PASSWORD: "SeedPass1",
};

function readIssues(error: AppError): { path: string; message: string; code: string }[] {
  return (error.details as { issues: { path: string; message: string; code: string }[] }).issues;
}

function expectSeedEnvError(source: NodeJS.ProcessEnv, expectedPaths: string[]): AppError {
  let caught: unknown;
  try {
    parseSeedAdminEnv(source);
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(AppError);
  const appError = caught as AppError;
  expect(appError.statusCode).toBe(400);
  expect(appError.code).toBe("INVALID_SEED_ENV");
  expect(appError.message).toBe("Invalid admin seed environment.");
  expect(appError.isOperational).toBe(true);

  const issues = readIssues(appError);
  // A single field can accumulate several issues (e.g. too short and missing an
  // uppercase letter), so compare the distinct paths that were flagged.
  expect([...new Set(issues.map((issue) => issue.path))].sort()).toEqual([...expectedPaths].sort());
  for (const issue of issues) {
    expect(typeof issue.message).toBe("string");
    expect(issue.message.length).toBeGreaterThan(0);
    expect(typeof issue.code).toBe("string");
    expect(issue.code.length).toBeGreaterThan(0);
  }
  return appError;
}

function loginAdmin(email: string, password: string): request.Test {
  return loginRequest(app, email, password);
}

function meWith(accessToken: string): request.Test {
  return request(app).get("/api/auth/me").set("Cookie", cookiePair("nb_access_token", accessToken));
}

describe("parseSeedAdminEnv()", () => {
  it("trims and lower-cases the configured admin credentials", () => {
    const parsed = parseSeedAdminEnv({
      ADMIN_NAME: "  Seed Administrator  ",
      ADMIN_EMAIL: "  Seed.Admin@Example.COM ",
      ADMIN_PASSWORD: "SeedPass1",
    });

    expect(parsed).toEqual({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    });
  });

  it("defaults ADMIN_NAME when it is absent", () => {
    const parsed = parseSeedAdminEnv({ ...VALID_SEED_ENV });

    expect(parsed).toEqual({
      name: "Platform Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    });
  });

  const invalidSeedEnvCases: Array<[string, NodeJS.ProcessEnv, string[]]> = [
    ["ADMIN_EMAIL is missing", { ADMIN_PASSWORD: "SeedPass1" }, ["ADMIN_EMAIL"]],
    ["ADMIN_PASSWORD is missing", { ADMIN_EMAIL: "seed.admin@example.com" }, ["ADMIN_PASSWORD"]],
    [
      "both credentials are missing",
      { ADMIN_NAME: "Seed Admin" },
      ["ADMIN_EMAIL", "ADMIN_PASSWORD"],
    ],
    [
      "the email is invalid",
      { ADMIN_EMAIL: "not-an-email", ADMIN_PASSWORD: "SeedPass1" },
      ["ADMIN_EMAIL"],
    ],
    [
      "the name is too short",
      { ADMIN_NAME: "A", ...VALID_SEED_ENV },
      ["ADMIN_NAME"],
    ],
    [
      "the name is blank",
      { ADMIN_NAME: "   ", ...VALID_SEED_ENV },
      ["ADMIN_NAME"],
    ],
    [
      "the name is too long",
      { ADMIN_NAME: "N".repeat(81), ...VALID_SEED_ENV },
      ["ADMIN_NAME"],
    ],
    [
      "the password is too short",
      { ADMIN_EMAIL: "seed.admin@example.com", ADMIN_PASSWORD: "Ab1" },
      ["ADMIN_PASSWORD"],
    ],
    [
      "the password has no uppercase letter",
      { ADMIN_EMAIL: "seed.admin@example.com", ADMIN_PASSWORD: "seedpass1" },
      ["ADMIN_PASSWORD"],
    ],
    [
      "the password has no lowercase letter",
      { ADMIN_EMAIL: "seed.admin@example.com", ADMIN_PASSWORD: "SEEDPASS1" },
      ["ADMIN_PASSWORD"],
    ],
    [
      "the password is longer than 72 characters",
      { ADMIN_EMAIL: "seed.admin@example.com", ADMIN_PASSWORD: `Aa$${"a".repeat(71)}` },
      ["ADMIN_PASSWORD"],
    ],
    [
      "the password is longer than 72 UTF-8 bytes",
      { ADMIN_EMAIL: "seed.admin@example.com", ADMIN_PASSWORD: `Aa$${"é".repeat(36)}` },
      ["ADMIN_PASSWORD"],
    ],
    [
      "several variables are invalid at once",
      { ADMIN_NAME: " ", ADMIN_EMAIL: "bad", ADMIN_PASSWORD: "weak" },
      ["ADMIN_NAME", "ADMIN_EMAIL", "ADMIN_PASSWORD"],
    ],
  ];

  it.each(invalidSeedEnvCases)("rejects the seed environment when %s", (_label, source, expectedPaths) => {
    const error = expectSeedEnvError(source, expectedPaths);

    // The details payload never echoes a password value.
    const serialized = JSON.stringify(error.details);
    const password = source.ADMIN_PASSWORD;
    if (typeof password === "string" && password.length > 0) {
      expect(serialized).not.toContain(password);
    }
  });

  it("reports readable messages for weak passwords", () => {
    let caught: unknown;
    try {
      parseSeedAdminEnv({ ADMIN_EMAIL: "seed.admin@example.com", ADMIN_PASSWORD: "weakpass" });
    } catch (error) {
      caught = error;
    }

    const issues = readIssues(caught as AppError);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "ADMIN_PASSWORD",
          message: "Password must contain at least one uppercase letter.",
        }),
      ]),
    );
  });
});

describe("seedAdmin() service", () => {
  beforeAll(async () => {
    await connectTestDatabase("seed_admin");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("creates an active admin account that can sign in and use admin endpoints", async () => {
    const result = await seedAdmin({
      name: "  Seed Administrator  ",
      email: "  Seed.Admin@Example.COM ",
      password: "SeedPass1",
    });

    expect(result.created).toBe(true);
    expect(result.updated).toBe(false);
    expect(result.user).toEqual({
      id: expect.any(String),
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      role: "admin",
      status: "active",
      provider: "local",
      photoUrl: null,
      phone: null,
      createdAt: expect.any(String),
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("tokenVersion");
    expect(serialized).not.toContain("SeedPass1");

    const stored = await UserModel.findOne({ email: "seed.admin@example.com" }).select("+passwordHash");
    expect(stored).not.toBeNull();
    expect(stored).toMatchObject({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      role: "admin",
      status: "active",
      provider: "local",
      tokenVersion: 0,
    });
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    expect(stored?.passwordHash).not.toContain("SeedPass1");
    expect(await verifyPassword("SeedPass1", stored?.passwordHash ?? "")).toBe(true);
    expect(await UserModel.countDocuments({ role: "admin" })).toBe(1);

    const login = await loginAdmin("SEED.ADMIN@example.com", "SeedPass1").expect(200);
    expect(login.body.data.user).toMatchObject({
      email: "seed.admin@example.com",
      role: "admin",
      status: "active",
    });
    const jar = toCookieJar(login);
    const listing = await request(app)
      .get("/api/admin/managers")
      .set("Cookie", cookiePair("nb_access_token", requireCookie(jar, "nb_access_token")))
      .expect(200);
    expect(listing.body).toMatchObject({
      success: true,
      data: { managers: [] },
      meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
    });
  });

  it("is idempotent when the admin already matches the environment", async () => {
    const input: SeedAdminInput = {
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    };
    const created = await seedAdmin(input);
    expect(created.created).toBe(true);

    const before = await UserModel.findById(created.user.id).select("+passwordHash");
    const login = await loginAdmin(input.email, input.password).expect(200);
    const accessToken = requireCookie(toCookieJar(login), "nb_access_token");

    const again = await seedAdmin({
      name: "  Seed Administrator ",
      email: "SEED.ADMIN@example.com",
      password: input.password,
    });

    expect(again.created).toBe(false);
    expect(again.updated).toBe(false);
    expect(again.user).toEqual(created.user);

    const after = await UserModel.findById(created.user.id).select("+passwordHash");
    expect(after?.passwordHash).toBe(before?.passwordHash);
    expect(after?.tokenVersion).toBe(0);
    expect(await UserModel.countDocuments({ role: "admin" })).toBe(1);
    expect(await SessionModel.countDocuments({ revokedAt: null })).toBe(1);
    await meWith(accessToken).expect(200);
  });

  it("updates only the display name without touching the password or sessions", async () => {
    const created = await seedAdmin({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    });
    const before = await UserModel.findById(created.user.id).select("+passwordHash");
    const login = await loginAdmin("seed.admin@example.com", "SeedPass1").expect(200);
    const accessToken = requireCookie(toCookieJar(login), "nb_access_token");

    const renamed = await seedAdmin({
      name: "  Renamed Administrator  ",
      email: "Seed.Admin@Example.com",
      password: "SeedPass1",
    });

    expect(renamed.created).toBe(false);
    expect(renamed.updated).toBe(true);
    expect(renamed.user).toMatchObject({
      id: created.user.id,
      name: "Renamed Administrator",
      email: "seed.admin@example.com",
      role: "admin",
      status: "active",
    });

    const after = await UserModel.findById(created.user.id).select("+passwordHash");
    expect(after?.name).toBe("Renamed Administrator");
    expect(after?.passwordHash).toBe(before?.passwordHash);
    expect(after?.tokenVersion).toBe(0);
    expect(await SessionModel.countDocuments({ revokedAt: null })).toBe(1);
    expect(await UserModel.countDocuments({ role: "admin" })).toBe(1);

    const me = await meWith(accessToken).expect(200);
    expect(me.body.data.user.name).toBe("Renamed Administrator");
  });

  it("rotates the password, bumps tokenVersion and revokes existing sessions on a password change", async () => {
    const created = await seedAdmin({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    });
    const before = await UserModel.findById(created.user.id).select("+passwordHash");
    const firstLogin = toCookieJar(await loginAdmin("seed.admin@example.com", "SeedPass1").expect(200));
    const secondLogin = toCookieJar(await loginAdmin("seed.admin@example.com", "SeedPass1").expect(200));
    const oldAccess = requireCookie(firstLogin, "nb_access_token");
    const oldRefresh = requireCookie(secondLogin, "nb_refresh_token");
    await meWith(oldAccess).expect(200);
    expect(await SessionModel.countDocuments({ user: created.user.id, revokedAt: null })).toBe(2);

    const updated = await seedAdmin({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "NewSeedPass2",
    });

    expect(updated.created).toBe(false);
    expect(updated.updated).toBe(true);
    expect(updated.user).toEqual(created.user);

    const after = await UserModel.findById(created.user.id).select("+passwordHash");
    expect(after?.passwordHash).not.toBe(before?.passwordHash);
    expect(after?.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    expect(await verifyPassword("NewSeedPass2", after?.passwordHash ?? "")).toBe(true);
    expect(await verifyPassword("SeedPass1", after?.passwordHash ?? "")).toBe(false);
    expect(after?.tokenVersion).toBe(1);

    const sessions = await SessionModel.find({ user: created.user.id });
    expect(sessions).toHaveLength(2);
    expect(sessions.every((session) => session.revokedAt instanceof Date)).toBe(true);

    // Outstanding access and refresh tokens stop working immediately.
    const meAfter = await meWith(oldAccess).expect(401);
    expect(meAfter.body.error.code).toBe("INVALID_ACCESS_TOKEN");
    const refreshAfter = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", cookiePair("nb_refresh_token", oldRefresh))
      .expect(401);
    expect(refreshAfter.body.error.code).toBe("INVALID_REFRESH_TOKEN");

    // The old password is rejected; the new one signs in admin with the bumped version.
    const oldPasswordLogin = await loginAdmin("seed.admin@example.com", "SeedPass1").expect(401);
    expect(oldPasswordLogin.body.error.code).toBe("INVALID_CREDENTIALS");

    const newLogin = await loginAdmin("seed.admin@example.com", "NewSeedPass2").expect(200);
    expect(newLogin.body.data.user).toMatchObject({ role: "admin", status: "active" });
    const newAccess = requireCookie(toCookieJar(newLogin), "nb_access_token");
    const me = await meWith(newAccess).expect(200);
    expect(me.body.data.user.role).toBe("admin");
    const listing = await request(app)
      .get("/api/admin/managers")
      .set("Cookie", cookiePair("nb_access_token", newAccess))
      .expect(200);
    expect(listing.body.success).toBe(true);
  });

  it("reactivates an inactive admin, bumps tokenVersion and revokes sessions", async () => {
    const created = await seedAdmin({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    });
    const login = await loginAdmin("seed.admin@example.com", "SeedPass1").expect(200);
    const jar = toCookieJar(login);
    const oldAccess = requireCookie(jar, "nb_access_token");
    const oldRefresh = requireCookie(jar, "nb_refresh_token");
    await meWith(oldAccess).expect(200);

    // Simulate an administrator being deactivated outside the seed script
    // (status only; tokenVersion and sessions are intentionally left intact to
    // prove the seed itself performs the revocation on reactivation).
    await UserModel.updateOne({ _id: created.user.id }, { $set: { status: "inactive" } });
    expect(await meWith(oldAccess).expect(401)).toMatchObject({
      body: { error: { code: "INVALID_ACCESS_TOKEN" } },
    });

    const reactivated = await seedAdmin({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    });

    expect(reactivated.created).toBe(false);
    expect(reactivated.updated).toBe(true);
    expect(reactivated.user).toMatchObject({ status: "active", role: "admin" });

    const stored = await UserModel.findById(created.user.id);
    expect(stored?.status).toBe("active");
    expect(stored?.tokenVersion).toBe(1);
    const sessions = await SessionModel.find({ user: created.user.id });
    expect(sessions.length).toBeGreaterThanOrEqual(1);
    expect(sessions.every((session) => session.revokedAt instanceof Date)).toBe(true);

    const refreshAfter = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", cookiePair("nb_refresh_token", oldRefresh))
      .expect(401);
    expect(refreshAfter.body.error.code).toBe("INVALID_REFRESH_TOKEN");

    // Running the seed again after reactivation is now a no-op.
    const again = await seedAdmin({
      name: "Seed Administrator",
      email: "seed.admin@example.com",
      password: "SeedPass1",
    });
    expect(again.created).toBe(false);
    expect(again.updated).toBe(false);
    expect((await UserModel.findById(created.user.id))?.tokenVersion).toBe(1);

    const newLogin = await loginAdmin("seed.admin@example.com", "SeedPass1").expect(200);
    expect(newLogin.body.data.user).toMatchObject({ role: "admin", status: "active" });
    await meWith(requireCookie(toCookieJar(newLogin), "nb_access_token")).expect(200);
  });

  it("gives a password-less admin account a usable password", async () => {
    const oauthAdmin = await createUserDirect({
      name: "OAuth Admin",
      email: "oauth.admin@example.com",
      role: "admin",
      provider: "google",
      googleId: "google-sub-oauth-admin",
      password: null,
    });

    const result = await seedAdmin({
      name: "OAuth Admin",
      email: "oauth.admin@example.com",
      password: "AddedPass1",
    });

    expect(result.created).toBe(false);
    expect(result.updated).toBe(true);
    const stored = await UserModel.findById(oauthAdmin._id).select("+passwordHash");
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    expect(await verifyPassword("AddedPass1", stored?.passwordHash ?? "")).toBe(true);
    // A password change is a credential change: old tokens are invalidated.
    expect(stored?.tokenVersion).toBe(1);

    const login = await loginAdmin("oauth.admin@example.com", "AddedPass1").expect(200);
    expect(login.body.data.user).toMatchObject({ role: "admin", status: "active" });
  });

  it("hashes passwords before persisting them so the plaintext never reaches MongoDB", async () => {
    const password = "PlainSecret9";
    await seedAdmin({ name: "Seed Administrator", email: "seed.admin@example.com", password });

    const raw = await mongoose.connection.collection("users").findOne({ email: "seed.admin@example.com" });
    expect(raw).not.toBeNull();
    expect(raw?.passwordHash).not.toBe(password);
    expect(raw?.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    expect(JSON.stringify(raw)).not.toContain(password);
    // The same password hashes differently for a fresh direct hash (random salt).
    expect(await hashPassword(password)).not.toBe(raw?.passwordHash);
  });

  it.each([
    ["customer", "customer", "active"],
    ["pending manager", "manager", "pending"],
    ["active manager", "manager", "active"],
  ] as const)(
    "refuses to take over an existing %s account",
    async (_label, role, status) => {
      const existing = await createUserDirect({
        name: "Existing Account",
        email: "taken@example.com",
        role,
        status,
        password: "ExistingPass1",
      });

      const attempt = seedAdmin({
        name: "Seed Administrator",
        email: "TAKEN@example.com",
        password: "SeedPass1",
      });
      await expect(attempt).rejects.toBeInstanceOf(AppError);
      await expect(attempt).rejects.toMatchObject({
        statusCode: 409,
        code: "ADMIN_EMAIL_CONFLICT",
        message:
          "Cannot seed an admin with taken@example.com: the email already belongs to a non-admin account.",
      });

      // The existing account is untouched and no admin was created.
      const stored = await UserModel.findById(existing._id).select("+passwordHash");
      expect(stored).toMatchObject({
        name: "Existing Account",
        email: "taken@example.com",
        role,
        status,
      });
      expect(stored?.passwordHash).toBe(existing.passwordHash);
      expect(stored?.tokenVersion).toBe(0);
      expect(await verifyPassword("ExistingPass1", stored?.passwordHash ?? "")).toBe(true);
      expect(await UserModel.countDocuments({ role: "admin" })).toBe(0);
      expect(await UserModel.countDocuments()).toBe(1);
    },
  );
});

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runSeedCli(env: Record<string, string | undefined>): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [tsxCli, seedScript], {
      cwd: serverRoot,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({ code, stdout, stderr });
    });
  });
}

describe("seed-admin CLI", () => {
  const baseUri = injectMongoUri() ?? process.env.MONGODB_URI ?? "";
  // Each CLI test gets its own database so tests never leak data into each
  // other without relying on concurrent dropDatabase calls.
  const makeCliUri = () => {
    const cliUrl = new URL(baseUri);
    cliUrl.pathname = `/nb_seed_cli_${randomBytes(4).toString("hex")}`;
    return cliUrl.toString();
  };

  it(
    "exits non-zero with readable configuration errors and never prints the password",
    async () => {
      const cliUri = makeCliUri();
      const result = await runSeedCli({
        MONGODB_URI: cliUri,
        ADMIN_EMAIL: "not-an-email",
        ADMIN_PASSWORD: "weakpassword",
      });

      expect(result.code).toBe(1);
      expect(result.stdout.trim()).toBe("");
      expect(result.stderr).toContain("Admin seed configuration is invalid:");
      expect(result.stderr).toContain("ADMIN_EMAIL");
      expect(result.stderr).toContain("ADMIN_PASSWORD");
      expect(result.stderr).not.toContain("weakpassword");
      expect(result.stderr).not.toContain("Admin account");
    },
    60_000,
  );

  it(
    "creates, leaves untouched and updates an admin against a real MongoDB database",
    async () => {
      const cliUri = makeCliUri();
      const baseEnv = {
        MONGODB_URI: cliUri,
        ADMIN_EMAIL: "CLI.Admin@Example.com",
        ADMIN_NAME: "CLI Administrator",
        ADMIN_PASSWORD: "CliSecret1",
      };

      const connection = await mongoose.createConnection(cliUri).asPromise();
      try {
        const created = await runSeedCli(baseEnv);
        expect(created.stderr.trim()).toBe("");
        expect(created.code).toBe(0);
        expect(created.stdout.trim()).toBe("Admin account created: cli.admin@example.com");
        expect(created.stdout).not.toContain("CliSecret1");

        const afterCreate = await connection.collection("users").find({}).toArray();
        expect(afterCreate).toHaveLength(1);
        expect(afterCreate[0]).toMatchObject({
          name: "CLI Administrator",
          email: "cli.admin@example.com",
          role: "admin",
          status: "active",
          provider: "local",
          tokenVersion: 0,
        });
        expect(afterCreate[0]?.passwordHash).toMatch(/^\$2[aby]\$10\$/);
        expect(await verifyPassword("CliSecret1", String(afterCreate[0]?.passwordHash))).toBe(true);

        const unchanged = await runSeedCli(baseEnv);
        expect(unchanged.stderr.trim()).toBe("");
        expect(unchanged.code).toBe(0);
        expect(unchanged.stdout.trim()).toBe("Admin account already up to date: cli.admin@example.com");
        expect(unchanged.stdout).not.toContain("CliSecret1");
        const afterUnchanged = await connection.collection("users").find({}).toArray();
        expect(afterUnchanged).toHaveLength(1);
        expect(afterUnchanged[0]?.passwordHash).toBe(afterCreate[0]?.passwordHash);
        expect(afterUnchanged[0]?.tokenVersion).toBe(0);

        const updated = await runSeedCli({
          ...baseEnv,
          ADMIN_NAME: "CLI Administrator Renamed",
          ADMIN_PASSWORD: "CliSecret2",
        });
        expect(updated.stderr.trim()).toBe("");
        expect(updated.code).toBe(0);
        expect(updated.stdout.trim()).toBe("Admin account updated: cli.admin@example.com");
        expect(updated.stdout).not.toContain("CliSecret2");
        expect(updated.stdout).not.toContain("CliSecret1");

        const afterUpdate = await connection.collection("users").find({}).toArray();
        expect(afterUpdate).toHaveLength(1);
        expect(afterUpdate[0]).toMatchObject({
          name: "CLI Administrator Renamed",
          email: "cli.admin@example.com",
          role: "admin",
          status: "active",
          tokenVersion: 1,
        });
        const newHash = String(afterUpdate[0]?.passwordHash);
        expect(newHash).not.toBe(afterCreate[0]?.passwordHash);
        expect(await verifyPassword("CliSecret2", newHash)).toBe(true);
        expect(await verifyPassword("CliSecret1", newHash)).toBe(false);
      } finally {
        // The CLI tests use uniquely named databases on the in-memory server;
        // avoid concurrent dropDatabase calls (see helpers/database.ts).
        await connection.close();
      }
    },
    90_000,
  );

  it(
    "reports a conflict with a non-admin account and exits non-zero",
    async () => {
      const cliUri = makeCliUri();
      const connection = await mongoose.createConnection(cliUri).asPromise();
      try {
        await connection.collection("users").insertOne({
          name: "Existing Customer",
          email: "cli.taken@example.com",
          role: "customer",
          status: "active",
          provider: "local",
          tokenVersion: 0,
          addresses: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        const result = await runSeedCli({
          MONGODB_URI: cliUri,
          ADMIN_EMAIL: "cli.taken@example.com",
          ADMIN_PASSWORD: "CliSecret3",
        });

        expect(result.code).toBe(1);
        expect(result.stdout.trim()).toBe("");
        expect(result.stderr).toContain("Admin seed failed:");
        expect(result.stderr).toContain("already belongs to a non-admin account");
        expect(result.stderr).not.toContain("CliSecret3");

        const docs = await connection.collection("users").find({}).toArray();
        expect(docs).toHaveLength(1);
        expect(docs[0]).toMatchObject({ name: "Existing Customer", role: "customer" });
        expect(docs[0]?.passwordHash).toBeUndefined();
      } finally {
        await connection.close();
      }
    },
    60_000,
  );
});
