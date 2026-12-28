import { Router, type Request } from "express";

import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import { clearAuthCookies } from "../../lib/cookies.js";
import { requireAuth } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import {
  changeUserPassword,
  getUserProfile,
  updateUserAddresses,
  updateUserProfile,
} from "./user.service.js";
import {
  changePasswordSchema,
  updateAddressesSchema,
  updateProfileSchema,
  type ChangePasswordInput,
  type UpdateAddressesInput,
  type UpdateProfileInput,
} from "./user.validation.js";

function requireUserId(req: Request): string {
  if (!req.user) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
  }
  return req.user.id;
}

/** Authenticated profile management: profile fields, password and saved addresses. */
export function createUsersRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/me", async (req, res) => {
    const user = await getUserProfile(requireUserId(req));
    sendSuccess(res, { user });
  });

  router.patch("/me", validate({ body: updateProfileSchema }), async (req, res) => {
    const input = getValidated<UpdateProfileInput>(req, "body");
    const user = await updateUserProfile(requireUserId(req), input);
    sendSuccess(res, { user });
  });

  router.patch("/me/password", validate({ body: changePasswordSchema }), async (req, res) => {
    const input = getValidated<ChangePasswordInput>(req, "body");
    await changeUserPassword(requireUserId(req), input);
    clearAuthCookies(res);
    sendSuccess(res, { passwordChanged: true });
  });

  router.patch(
    "/me/addresses",
    validate({ body: updateAddressesSchema }),
    async (req, res) => {
      const input = getValidated<UpdateAddressesInput>(req, "body");
      const user = await updateUserAddresses(requireUserId(req), input);
      sendSuccess(res, { user });
    },
  );

  return router;
}
