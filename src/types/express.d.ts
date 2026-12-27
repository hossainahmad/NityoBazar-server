import type { PublicUser } from "../modules/users/user.presenter.js";

declare global {
  namespace Express {
    interface Request {
      /** Parsed, validated inputs stored by the validate() middleware. */
      validated?: {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      };
      /** Authenticated active user, set by requireAuth after a database check. */
      user?: PublicUser;
    }
  }
}

export {};
