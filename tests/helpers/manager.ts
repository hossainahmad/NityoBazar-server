import type { Express } from "express";
import type { HydratedDocument } from "mongoose";

import type { Store } from "../../src/modules/stores/store.model.js";
import type { User } from "../../src/modules/users/user.model.js";
import { createUserWithSession, type CookieJar } from "./auth.js";
import { createStore, type StoreFactoryInput } from "./catalogue.js";

export interface ManagerContextOptions {
  email?: string;
  name?: string;
  storeSlug?: string;
  storeFields?: Partial<Omit<StoreFactoryInput, "slug" | "manager">>;
  /** Set false to create an active manager with no assigned store. */
  assignStore?: boolean;
}

export interface ManagerContext {
  manager: HydratedDocument<User>;
  cookies: CookieJar;
  store: HydratedDocument<Store>;
}

/** Creates an active manager session and an assigned store for manager tests. */
export async function createManagerContext(
  app: Express,
  options: ManagerContextOptions = {},
): Promise<ManagerContext> {
  const { user: manager, cookies } = await createUserWithSession(app, {
    name: options.name ?? "Store Manager",
    email: options.email ?? "manager@example.com",
    role: "manager",
    status: "active",
  });

  const store = await createStore({
    slug: options.storeSlug ?? "assigned-store",
    name: "Assigned Store",
    ...options.storeFields,
    ...(options.assignStore === false ? {} : { manager: manager._id }),
  });

  return { manager, cookies, store };
}
