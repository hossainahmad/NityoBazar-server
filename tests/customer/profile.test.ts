import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { verifyPassword } from "../../src/lib/password.js";
import { loginWithGoogle } from "../../src/modules/auth/auth.service.js";
import { SessionModel } from "../../src/modules/auth/session.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import {
  DEFAULT_PASSWORD,
  cookieHeader,
  createUserDirect,
  createUserWithSession,
  findSetCookie,
  loginRequest,
} from "../helpers/auth.js";
import { authGet, authPatch } from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const app = createApp();

const sampleAddress = {
  label: "Home",
  recipient: "Ayesha Rahman",
  phone: "+8801711000000",
  address: "House 12, Road 5, Dhanmondi",
  area: "Dhanmondi",
  city: "Dhaka",
  postcode: "1209",
  isDefault: true,
};

describe("profile management", () => {
  beforeAll(async () => {
    await connectTestDatabase("profile");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("GET /api/users/me", () => {
    it("requires authentication", async () => {
      const response = await request(app).get("/api/users/me").expect(401);
      expect(response.body.error.code).toBe("UNAUTHENTICATED");
    });

    it("returns the profile shape with addresses and updatedAt but no secrets", async () => {
      const { user, cookies: jar } = await createUserWithSession(app, {
        name: "Ayesha Rahman",
        email: "ayesha@example.com",
      });

      const response = await authGet(app, jar, "/api/users/me").expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          user: {
            id: user._id.toString(),
            name: "Ayesha Rahman",
            email: "ayesha@example.com",
            role: "customer",
            status: "active",
            provider: "local",
            photoUrl: null,
            phone: null,
            createdAt: user.createdAt.toISOString(),
            addresses: [],
            updatedAt: user.updatedAt.toISOString(),
          },
        },
      });
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain("passwordHash");
      expect(serialized).not.toContain("tokenVersion");
    });

    it("keeps /api/auth/me as the compact public user shape", async () => {
      const { cookies: jar } = await createUserWithSession(app, { email: "compact@example.com" });
      const response = await authGet(app, jar, "/api/auth/me").expect(200);
      expect(response.body.data.user).not.toHaveProperty("addresses");
      expect(response.body.data.user).not.toHaveProperty("updatedAt");
    });
  });

  describe("PATCH /api/users/me", () => {
    it("updates name, photo and phone and persists the changes", async () => {
      const { cookies: jar } = await createUserWithSession(app, { email: "edit@example.com" });

      const response = await authPatch(app, jar, "/api/users/me", {
        name: "  Nusrat Jahan ",
        photoUrl: " https://cdn.example.com/nusrat.jpg ",
        phone: "+880 1811-222222",
      }).expect(200);

      expect(response.body.data.user).toMatchObject({
        name: "Nusrat Jahan",
        photoUrl: "https://cdn.example.com/nusrat.jpg",
        phone: "+880 1811-222222",
      });

      const reloaded = await authGet(app, jar, "/api/users/me").expect(200);
      expect(reloaded.body.data.user).toMatchObject({
        name: "Nusrat Jahan",
        photoUrl: "https://cdn.example.com/nusrat.jpg",
        phone: "+880 1811-222222",
      });
    });

    it("clears photo and phone with null or blank strings", async () => {
      const { cookies: jar } = await createUserWithSession(app, { email: "clear@example.com" });

      await authPatch(app, jar, "/api/users/me", {
        photoUrl: "https://cdn.example.com/a.jpg",
        phone: "+8801711000000",
      }).expect(200);

      const cleared = await authPatch(app, jar, "/api/users/me", {
        photoUrl: "   ",
        phone: null,
      }).expect(200);

      expect(cleared.body.data.user).toMatchObject({ photoUrl: null, phone: null });
    });

    it("ignores attempts to change protected fields", async () => {
      const { user, cookies: jar } = await createUserWithSession(app, { email: "protect@example.com" });

      const response = await authPatch(app, jar, "/api/users/me", {
        name: "Updated Name",
        email: "hijack@example.com",
        role: "admin",
        status: "inactive",
        provider: "google",
      }).expect(200);

      expect(response.body.data.user).toMatchObject({
        name: "Updated Name",
        email: "protect@example.com",
        role: "customer",
        status: "active",
        provider: "local",
      });
      const stored = await UserModel.findById(user._id).lean();
      expect(stored?.role).toBe("customer");
      expect(stored?.email).toBe("protect@example.com");
    });

    it("validates profile fields and requires at least one update", async () => {
      const { cookies: jar } = await createUserWithSession(app, { email: "invalid@example.com" });

      const empty = await authPatch(app, jar, "/api/users/me", {}).expect(422);
      expect(empty.body.error.code).toBe("VALIDATION_ERROR");

      const invalid = await authPatch(app, jar, "/api/users/me", {
        name: "A",
        photoUrl: "ftp://example.com/a.jpg",
        phone: "abc",
      }).expect(422);
      const paths = (
        invalid.body.error.details.issues as Array<{ path: string }>
      ).map((issue) => issue.path);
      expect(paths).toEqual(expect.arrayContaining(["name", "photoUrl", "phone"]));
    });
  });

  describe("PATCH /api/users/me/password", () => {
    it("changes the password, revokes existing sessions and clears cookies", async () => {
      const { user, cookies: jar } = await createUserWithSession(app, { email: "pass@example.com" });
      await loginRequest(app, "pass@example.com").expect(200);

      const response = await authPatch(app, jar, "/api/users/me/password", {
        currentPassword: DEFAULT_PASSWORD,
        newPassword: "NewPassword2",
      }).expect(200);

      expect(response.body).toEqual({ success: true, data: { passwordChanged: true } });
      expect(findSetCookie(response, "nb_access_token")).toMatch(/^nb_access_token=;/);
      expect(findSetCookie(response, "nb_refresh_token")).toMatch(/^nb_refresh_token=;/);

      const stored = await UserModel.findById(user._id).select("+passwordHash");
      expect(stored?.tokenVersion).toBe(1);
      expect(await verifyPassword("NewPassword2", stored?.passwordHash ?? "")).toBe(true);
      expect(await verifyPassword(DEFAULT_PASSWORD, stored?.passwordHash ?? "")).toBe(false);
      expect(await SessionModel.countDocuments({ user: user._id, revokedAt: null })).toBe(0);

      await request(app)
        .get("/api/users/me")
        .set("Cookie", cookieHeader(jar))
        .expect(401);
      await loginRequest(app, "pass@example.com", DEFAULT_PASSWORD).expect(401);
      await loginRequest(app, "pass@example.com", "NewPassword2").expect(200);
    });

    it("rejects an incorrect current password without changing anything", async () => {
      const { user, cookies: jar } = await createUserWithSession(app, { email: "wrong@example.com" });

      const response = await authPatch(app, jar, "/api/users/me/password", {
        currentPassword: "WrongPass1",
        newPassword: "NewPassword2",
      }).expect(400);

      expect(response.body).toEqual({
        success: false,
        error: {
          code: "INVALID_CURRENT_PASSWORD",
          message: "Your current password is incorrect.",
        },
      });
      const stored = await UserModel.findById(user._id).select("+passwordHash");
      expect(stored?.tokenVersion).toBe(0);
      expect(await SessionModel.countDocuments({ user: user._id, revokedAt: null })).toBe(1);
      await loginRequest(app, "wrong@example.com", DEFAULT_PASSWORD).expect(200);
    });

    it("returns PASSWORD_NOT_SET for Google-only accounts", async () => {
      const user = await createUserDirect({
        email: "googlepass@example.com",
        password: null,
        provider: "google",
        googleId: "google-sub-pass",
      });
      // Google accounts have no password login; mint a real session through the OAuth service.
      const { tokens } = await loginWithGoogle(
        {
          googleId: "google-sub-pass",
          email: user.email,
          emailVerified: true,
          name: user.name,
          picture: null,
        },
        { userAgent: "vitest", ip: "127.0.0.1" },
      );
      const jar = {
        nb_access_token: tokens.accessToken,
        nb_refresh_token: tokens.refreshToken,
      };
      const response = await authPatch(app, jar, "/api/users/me/password", {
        currentPassword: DEFAULT_PASSWORD,
        newPassword: "NewPassword2",
      }).expect(400);
      expect(response.body.error.code).toBe("PASSWORD_NOT_SET");
    });

    it("validates the new password policy", async () => {
      const { cookies: jar } = await createUserWithSession(app, { email: "policy@example.com" });

      const response = await authPatch(app, jar, "/api/users/me/password", {
        currentPassword: DEFAULT_PASSWORD,
        newPassword: "weak",
      }).expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.details.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "newPassword" })]),
      );
    });
  });

  describe("PATCH /api/users/me/addresses", () => {
    it("saves addresses, defaults the first when none is marked, and replaces the list", async () => {
      const { cookies: jar } = await createUserWithSession(app, { email: "addr@example.com" });

      const first = await authPatch(app, jar, "/api/users/me/addresses", {
        addresses: [
          sampleAddress,
          {
            label: "Office",
            recipient: "Ayesha Rahman",
            phone: "+8801711000001",
            address: "Level 4, Gulshan Avenue",
            city: "Dhaka",
            isDefault: false,
          },
        ],
      }).expect(200);

      const saved = first.body.data.user.addresses as Array<Record<string, unknown>>;
      expect(saved).toHaveLength(2);
      expect(saved[0]).toMatchObject({
        label: "Home",
        recipient: "Ayesha Rahman",
        phone: "+8801711000000",
        address: "House 12, Road 5, Dhanmondi",
        area: "Dhanmondi",
        city: "Dhaka",
        postcode: "1209",
        isDefault: true,
      });
      expect(saved[0]?.id).toMatch(/^[a-f\d]{24}$/);
      expect(saved[1]).toMatchObject({ label: "Office", area: null, postcode: null, isDefault: false });

      const replaced = await authPatch(app, jar, "/api/users/me/addresses", {
        addresses: [{ ...sampleAddress, isDefault: false, label: "Parents" }],
      }).expect(200);
      const replacedAddresses = replaced.body.data.user.addresses as Array<Record<string, unknown>>;
      expect(replacedAddresses).toHaveLength(1);
      expect(replacedAddresses[0]).toMatchObject({ label: "Parents", isDefault: true });
      expect(replacedAddresses[0]?.id).not.toBe(saved[0]?.id);

      const cleared = await authPatch(app, jar, "/api/users/me/addresses", {
        addresses: [],
      }).expect(200);
      expect(cleared.body.data.user.addresses).toEqual([]);
    });

    it("rejects multiple defaults, more than five addresses and invalid fields", async () => {
      const { cookies: jar } = await createUserWithSession(app, { email: "addrbad@example.com" });

      const twoDefaults = await authPatch(app, jar, "/api/users/me/addresses", {
        addresses: [sampleAddress, { ...sampleAddress, label: "Office" }],
      }).expect(422);
      expect(twoDefaults.body.error.code).toBe("VALIDATION_ERROR");

      const six = Array.from({ length: 6 }, (_, index) => ({
        ...sampleAddress,
        label: `Address ${index + 1}`,
        isDefault: index === 0,
      }));
      const tooMany = await authPatch(app, jar, "/api/users/me/addresses", { addresses: six }).expect(422);
      expect(tooMany.body.error.code).toBe("VALIDATION_ERROR");

      const invalid = await authPatch(app, jar, "/api/users/me/addresses", {
        addresses: [{ ...sampleAddress, recipient: "A", phone: "x", address: "abc", city: "" }],
      }).expect(422);
      const paths = (invalid.body.error.details.issues as Array<{ path: string }>).map(
        (issue) => issue.path,
      );
      expect(paths).toEqual(
        expect.arrayContaining([
          "addresses.0.recipient",
          "addresses.0.phone",
          "addresses.0.address",
          "addresses.0.city",
        ]),
      );
    });
  });
});
