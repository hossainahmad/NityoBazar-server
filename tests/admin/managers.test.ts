import type { HydratedDocument } from "mongoose";
import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { SessionModel } from "../../src/modules/auth/session.model.js";
import { UserModel, type User } from "../../src/modules/users/user.model.js";
import {
  cookieHeader,
  cookiePair,
  createUserDirect,
  createUserWithSession,
  loginRequest,
  requireCookie,
  toCookieJar,
  type CookieJar,
} from "../helpers/auth.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const app = createApp();

function listManagers(jar: CookieJar, query = ""): request.Test {
  return request(app)
    .get(`/api/admin/managers${query}`)
    .set("Cookie", cookieHeader(jar));
}

function setManagerStatus(jar: CookieJar, managerId: string, body: Record<string, unknown>): request.Test {
  return request(app)
    .patch(`/api/admin/managers/${managerId}/status`)
    .set("Cookie", cookieHeader(jar))
    .send(body);
}

interface ManagerFixture {
  admin: HydratedDocument<User>;
  adminCookies: CookieJar;
  customer: HydratedDocument<User>;
  managers: {
    karimAhmed: HydratedDocument<User>;
    fatima: HydratedDocument<User>;
    rahim: HydratedDocument<User>;
    karimKhan: HydratedDocument<User>;
    ayesha: HydratedDocument<User>;
  };
}

/** Creates an admin session plus five managers (newest last) and a decoy customer. */
async function seedManagerList(): Promise<ManagerFixture> {
  const { user: admin, cookies: adminCookies } = await createUserWithSession(app, {
    name: "Admin User",
    email: "admin@example.com",
    role: "admin",
  });

  const customer = await createUserDirect({
    name: "Karim Customer",
    email: "karim.customer@example.com",
    role: "customer",
    password: null,
  });

  const karimAhmed = await createUserDirect({
    name: "Karim Ahmed",
    email: "karim@example.com",
    role: "manager",
    status: "pending",
    password: null,
  });
  const fatima = await createUserDirect({
    name: "Fatima Noor",
    email: "fatima@example.com",
    role: "manager",
    status: "active",
    password: null,
  });
  const rahim = await createUserDirect({
    name: "Rahim Uddin",
    email: "rahim@example.com",
    role: "manager",
    status: "inactive",
    password: null,
  });
  const karimKhan = await createUserDirect({
    name: "Karim Khan",
    email: "kk@example.com",
    role: "manager",
    status: "pending",
    password: null,
  });
  const ayesha = await createUserDirect({
    name: "Ayesha Akter",
    email: "ayesha.karim@example.com",
    role: "manager",
    status: "active",
    password: null,
  });

  return { admin, adminCookies, customer, managers: { karimAhmed, fatima, rahim, karimKhan, ayesha } };
}

function idsOf(response: request.Response): string[] {
  const managers = response.body.data.managers as { id: string }[];
  return managers.map((manager) => manager.id);
}

describe("admin manager management", () => {
  beforeAll(async () => {
    await connectTestDatabase("admin_managers");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("authorization", () => {
    it("rejects anonymous requests with 401 for listing and status updates", async () => {
      const manager = await createUserDirect({ email: "someone@example.com", role: "manager" });

      const list = await request(app).get("/api/admin/managers").expect(401);
      expect(list.body).toEqual({
        success: false,
        error: { code: "UNAUTHENTICATED", message: "Authentication is required." },
      });

      const patch = await request(app)
        .patch(`/api/admin/managers/${manager._id.toString()}/status`)
        .send({ status: "active" })
        .expect(401);
      expect(patch.body.error.code).toBe("UNAUTHENTICATED");
    });

    it("rejects invalid access token cookies with INVALID_ACCESS_TOKEN", async () => {
      const response = await request(app)
        .get("/api/admin/managers")
        .set("Cookie", cookiePair("nb_access_token", "forged-token"))
        .expect(401);
      expect(response.body.error.code).toBe("INVALID_ACCESS_TOKEN");
    });

    it.each(["customer", "manager"] as const)("forbids %s accounts from listing and updating managers", async (role) => {
      const actor = await createUserWithSession(app, {
        email: `${role}@example.com`,
        role,
      });
      const target = await createUserDirect({ email: "target@example.com", role: "manager", status: "pending" });

      const list = await listManagers(actor.cookies).expect(403);
      expect(list.body).toEqual({
        success: false,
        error: { code: "FORBIDDEN", message: "You do not have permission to perform this action." },
      });

      const patch = await setManagerStatus(actor.cookies, target._id.toString(), { status: "active" }).expect(403);
      expect(patch.body.error.code).toBe("FORBIDDEN");

      // The manager was not activated by the forbidden request.
      const unchanged = await UserModel.findById(target._id);
      expect(unchanged?.status).toBe("pending");
      expect(unchanged?.tokenVersion).toBe(0);
    });
  });

  describe("GET /api/admin/managers", () => {
    it("lists only managers, newest first, with pagination metadata and public fields", async () => {
      const { adminCookies, managers } = await seedManagerList();

      const response = await listManagers(adminCookies).expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.meta).toEqual({ page: 1, limit: 20, total: 5, totalPages: 1 });
      expect(idsOf(response)).toEqual([
        managers.ayesha._id.toString(),
        managers.karimKhan._id.toString(),
        managers.rahim._id.toString(),
        managers.fatima._id.toString(),
        managers.karimAhmed._id.toString(),
      ]);

      for (const manager of response.body.data.managers as Record<string, unknown>[]) {
        expect(manager).toEqual({
          id: expect.any(String),
          name: expect.any(String),
          email: expect.any(String),
          role: "manager",
          status: expect.stringMatching(/^(active|pending|inactive)$/),
          provider: "local",
          photoUrl: null,
          phone: null,
          createdAt: expect.any(String),
        });
      }
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain("passwordHash");
      expect(serialized).not.toContain("tokenVersion");
      expect(serialized).not.toContain("googleId");
    });

    it("filters by account status", async () => {
      const { adminCookies, managers } = await seedManagerList();

      const pending = await listManagers(adminCookies, "?status=pending").expect(200);
      expect(idsOf(pending)).toEqual([managers.karimKhan._id.toString(), managers.karimAhmed._id.toString()]);
      expect(pending.body.meta).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1 });

      const active = await listManagers(adminCookies, "?status=active").expect(200);
      expect(idsOf(active)).toEqual([managers.ayesha._id.toString(), managers.fatima._id.toString()]);
      expect(active.body.meta.total).toBe(2);

      const inactive = await listManagers(adminCookies, "?status=inactive").expect(200);
      expect(idsOf(inactive)).toEqual([managers.rahim._id.toString()]);
      expect(inactive.body.meta.total).toBe(1);
    });

    it("searches names and emails case-insensitively within managers only", async () => {
      const { adminCookies } = await seedManagerList();

      // "karim" matches two manager names and one manager email; the customer
      // "Karim Customer" and the admin are excluded by the role filter.
      const lower = await listManagers(adminCookies, "?search=karim").expect(200);
      expect(lower.body.data.managers.map((manager: { email: string }) => manager.email)).toEqual([
        "ayesha.karim@example.com",
        "kk@example.com",
        "karim@example.com",
      ]);
      expect(lower.body.meta.total).toBe(3);

      const upper = await listManagers(adminCookies, "?search=KARIM").expect(200);
      expect(idsOf(upper)).toEqual(idsOf(lower));

      const padded = await listManagers(adminCookies, "?search=%20%20karim%20%20").expect(200);
      expect(idsOf(padded)).toEqual(idsOf(lower));

      const emailMatch = await listManagers(adminCookies, "?search=KARIM@EXAMPLE").expect(200);
      expect(emailMatch.body.data.managers.map((manager: { email: string }) => manager.email)).toEqual([
        "ayesha.karim@example.com",
        "karim@example.com",
      ]);

      const combined = await listManagers(adminCookies, "?status=active&search=karim").expect(200);
      expect(combined.body.data.managers.map((manager: { email: string }) => manager.email)).toEqual([
        "ayesha.karim@example.com",
      ]);
      expect(combined.body.meta).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });

      // Empty search is treated as no search.
      const emptySearch = await listManagers(adminCookies, "?search=").expect(200);
      expect(emptySearch.body.meta.total).toBe(5);
    });

    it("escapes regex metacharacters in the search term", async () => {
      const { adminCookies } = await seedManagerList();

      for (const term of [".*", "^Karim", "karim.*", "(", "[a-z]+", "a|b"]) {
        const response = await listManagers(adminCookies, `?search=${encodeURIComponent(term)}`).expect(200);
        expect(response.body.data.managers, `search=${term}`).toEqual([]);
        expect(response.body.meta.total, `search=${term}`).toBe(0);
      }

      // A literal dot in an email still matches when escaped correctly.
      const literal = await listManagers(adminCookies, `?search=${encodeURIComponent("ayesha.karim")}`).expect(200);
      expect(literal.body.meta.total).toBe(1);
    });

    it("paginates and reports accurate metadata, including pages past the end", async () => {
      const { adminCookies, managers } = await seedManagerList();

      const page1 = await listManagers(adminCookies, "?page=1&limit=2").expect(200);
      expect(idsOf(page1)).toEqual([
        managers.ayesha._id.toString(),
        managers.karimKhan._id.toString(),
      ]);
      expect(page1.body.meta).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });

      const page2 = await listManagers(adminCookies, "?page=2&limit=2").expect(200);
      expect(idsOf(page2)).toEqual([managers.rahim._id.toString(), managers.fatima._id.toString()]);
      expect(page2.body.meta).toEqual({ page: 2, limit: 2, total: 5, totalPages: 3 });

      const page3 = await listManagers(adminCookies, "?page=3&limit=2").expect(200);
      expect(idsOf(page3)).toEqual([managers.karimAhmed._id.toString()]);
      expect(page3.body.meta).toEqual({ page: 3, limit: 2, total: 5, totalPages: 3 });

      const page4 = await listManagers(adminCookies, "?page=4&limit=2").expect(200);
      expect(page4.body.data.managers).toEqual([]);
      expect(page4.body.meta).toEqual({ page: 4, limit: 2, total: 5, totalPages: 3 });

      const pendingPage2 = await listManagers(adminCookies, "?status=pending&page=2&limit=1").expect(200);
      expect(idsOf(pendingPage2)).toEqual([managers.karimAhmed._id.toString()]);
      expect(pendingPage2.body.meta).toEqual({ page: 2, limit: 1, total: 2, totalPages: 2 });
    });

    it("returns an empty list with zero metadata when no managers exist", async () => {
      const { cookies } = await createUserWithSession(app, { email: "solo-admin@example.com", role: "admin" });

      const response = await listManagers(cookies).expect(200);

      expect(response.body.data.managers).toEqual([]);
      expect(response.body.meta).toEqual({ page: 1, limit: 20, total: 0, totalPages: 0 });
    });

    it.each([
      ["page=0", "page"],
      ["page=-1", "page"],
      ["page=abc", "page"],
      ["page=1.5", "page"],
      ["limit=0", "limit"],
      ["limit=101", "limit"],
      ["limit=abc", "limit"],
      ["limit=2.5", "limit"],
      ["status=superuser", "status"],
    ])("rejects invalid query %s with a 422 issue on %s", async (query, path) => {
      const { adminCookies } = await seedManagerList();

      const response = await listManagers(adminCookies, `?${query}`).expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      const issues = response.body.error.details.issues as { path: string; message: string }[];
      expect(issues).toEqual(expect.arrayContaining([expect.objectContaining({ path })]));
      for (const issue of issues) {
        expect(issue.message.length).toBeGreaterThan(0);
      }
    });

    it("rejects a search term longer than 100 characters", async () => {
      const { adminCookies } = await seedManagerList();

      const response = await listManagers(adminCookies, `?search=${"a".repeat(101)}`).expect(422);

      expect(response.body.error.details.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "search" })]),
      );
    });
  });

  describe("PATCH /api/admin/managers/:id/status", () => {
    it("activates a pending manager so they can sign in", async () => {
      const { cookies: adminCookies } = await createUserWithSession(app, { email: "admin@example.com", role: "admin" });
      const manager = await createUserDirect({
        name: "Pending Manager",
        email: "pending.manager@example.com",
        role: "manager",
        status: "pending",
      });

      // A pending manager cannot log in before approval.
      const beforeLogin = await loginRequest(app, manager.email).expect(403);
      expect(beforeLogin.body.error.code).toBe("ACCOUNT_PENDING_APPROVAL");

      const response = await setManagerStatus(adminCookies, manager._id.toString(), { status: "active" }).expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          manager: {
            id: manager._id.toString(),
            name: "Pending Manager",
            email: "pending.manager@example.com",
            role: "manager",
            status: "active",
            provider: "local",
            photoUrl: null,
            phone: null,
            createdAt: manager.createdAt.toISOString(),
          },
        },
      });

      const stored = await UserModel.findById(manager._id);
      expect(stored?.status).toBe("active");
      expect(stored?.tokenVersion).toBe(0);

      const login = await loginRequest(app, manager.email).expect(200);
      const jar = toCookieJar(login);
      const me = await request(app)
        .get("/api/auth/me")
        .set("Cookie", cookiePair("nb_access_token", requireCookie(jar, "nb_access_token")))
        .expect(200);
      expect(me.body.data.user).toMatchObject({ role: "manager", status: "active" });
    });

    it("treats deactivation as revoking sessions immediately, and reactivation restores login", async () => {
      const { cookies: adminCookies } = await createUserWithSession(app, { email: "admin@example.com", role: "admin" });
      const manager = await createUserDirect({
        name: "Active Manager",
        email: "active.manager@example.com",
        role: "manager",
        status: "active",
      });
      const login = await loginRequest(app, manager.email).expect(200);
      const managerJar = toCookieJar(login);
      const managerAccess = requireCookie(managerJar, "nb_access_token");
      const managerRefresh = requireCookie(managerJar, "nb_refresh_token");

      const me = () =>
        request(app).get("/api/auth/me").set("Cookie", cookiePair("nb_access_token", managerAccess));
      const refresh = () =>
        request(app).post("/api/auth/refresh").set("Cookie", cookiePair("nb_refresh_token", managerRefresh));
      await me().expect(200);

      const deactivated = await setManagerStatus(adminCookies, manager._id.toString(), { status: "inactive" }).expect(
        200,
      );
      expect(deactivated.body.data.manager.status).toBe("inactive");

      const storedAfterDeactivation = await UserModel.findById(manager._id);
      expect(storedAfterDeactivation?.status).toBe("inactive");
      expect(storedAfterDeactivation?.tokenVersion).toBe(1);
      const sessions = await SessionModel.find({ user: manager._id });
      expect(sessions.length).toBeGreaterThanOrEqual(1);
      expect(sessions.every((session) => session.revokedAt instanceof Date)).toBe(true);

      // Both outstanding tokens stop working immediately.
      const meAfter = await me().expect(401);
      expect(meAfter.body.error.code).toBe("INVALID_ACCESS_TOKEN");
      const refreshAfter = await refresh().expect(401);
      expect(refreshAfter.body.error.code).toBe("INVALID_REFRESH_TOKEN");

      const loginBlocked = await loginRequest(app, manager.email).expect(403);
      expect(loginBlocked.body.error.code).toBe("ACCOUNT_INACTIVE");

      // Deactivating again is idempotent and does not bump tokenVersion a second time.
      const deactivatedAgain = await setManagerStatus(adminCookies, manager._id.toString(), {
        status: "inactive",
      }).expect(200);
      expect(deactivatedAgain.body.data.manager.status).toBe("inactive");
      expect((await UserModel.findById(manager._id))?.tokenVersion).toBe(1);

      // Reactivation allows a fresh login but does not un-revoke old sessions; the
      // token version stays at 1 so old access tokens remain invalid.
      const reactivated = await setManagerStatus(adminCookies, manager._id.toString(), { status: "active" }).expect(200);
      expect(reactivated.body.data.manager.status).toBe("active");
      expect((await UserModel.findById(manager._id))?.tokenVersion).toBe(1);

      await me().expect(401);
      await refresh().expect(401);

      const newLogin = await loginRequest(app, manager.email).expect(200);
      const newJar = toCookieJar(newLogin);
      const meWithNewToken = await request(app)
        .get("/api/auth/me")
        .set("Cookie", cookiePair("nb_access_token", requireCookie(newJar, "nb_access_token")))
        .expect(200);
      expect(meWithNewToken.body.data.user).toMatchObject({ role: "manager", status: "active" });
      await request(app)
        .post("/api/auth/refresh")
        .set("Cookie", cookiePair("nb_refresh_token", requireCookie(newJar, "nb_refresh_token")))
        .expect(200);
    });

    it("is idempotent when activating an already active manager with a live session", async () => {
      const { cookies: adminCookies } = await createUserWithSession(app, { email: "admin@example.com", role: "admin" });
      const manager = await createUserDirect({
        email: "still.active@example.com",
        role: "manager",
        status: "active",
      });
      const managerJar = toCookieJar(await loginRequest(app, manager.email).expect(200));
      const managerAccess = requireCookie(managerJar, "nb_access_token");

      const response = await setManagerStatus(adminCookies, manager._id.toString(), { status: "active" }).expect(200);

      expect(response.body.data.manager.status).toBe("active");
      const stored = await UserModel.findById(manager._id);
      expect(stored?.tokenVersion).toBe(0);
      expect(await SessionModel.countDocuments({ user: manager._id, revokedAt: null })).toBe(1);
      await request(app)
        .get("/api/auth/me")
        .set("Cookie", cookiePair("nb_access_token", managerAccess))
        .expect(200);
    });

    it("rejects invalid status values without changing the account", async () => {
      const { cookies: adminCookies } = await createUserWithSession(app, { email: "admin@example.com", role: "admin" });
      const manager = await createUserDirect({ email: "manager@example.com", role: "manager", status: "pending" });

      for (const body of [{ status: "pending" }, { status: "approved" }, { status: 1 }, {}]) {
        const response = await setManagerStatus(adminCookies, manager._id.toString(), body).expect(422);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
        expect(response.body.error.details.issues).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: "status" })]),
        );
      }

      const unchanged = await UserModel.findById(manager._id);
      expect(unchanged?.status).toBe("pending");
      expect(unchanged?.tokenVersion).toBe(0);
    });

    it.each(["not-an-id", "abc123", "zzzzzzzzzzzzzzzzzzzzzzzz", `${"a".repeat(24)}x`])(
      "rejects malformed manager id %s with 422",
      async (invalidId) => {
        const { cookies: adminCookies } = await createUserWithSession(app, { email: "admin@example.com", role: "admin" });

        const response = await setManagerStatus(adminCookies, invalidId, { status: "active" }).expect(422);

        expect(response.body.error.code).toBe("VALIDATION_ERROR");
        expect(response.body.error.details.issues).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: "id" })]),
        );
      },
    );

    it("returns 404 MANAGER_NOT_FOUND for unknown ids, customers, admins and deleted managers", async () => {
      const { user: admin, cookies: adminCookies } = await createUserWithSession(app, {
        email: "admin@example.com",
        role: "admin",
      });
      const customer = await createUserDirect({ email: "customer@example.com", role: "customer" });
      const deleted = await createUserDirect({ email: "deleted@example.com", role: "manager" });
      await UserModel.deleteOne({ _id: deleted._id });

      const targets: Array<[string, string]> = [
        ["a missing manager", new Types.ObjectId().toString()],
        ["a customer", customer._id.toString()],
        ["an administrator", admin._id.toString()],
        ["a deleted manager", deleted._id.toString()],
      ];

      for (const [label, id] of targets) {
        const response = await setManagerStatus(adminCookies, id, { status: "inactive" }).expect(404);
        expect(response.body, label).toEqual({
          success: false,
          error: { code: "MANAGER_NOT_FOUND", message: "Manager not found." },
        });
      }
    });
  });
});
