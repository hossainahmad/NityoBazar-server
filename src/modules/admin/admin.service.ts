import { AppError } from "../../lib/app-error.js";
import type { PaginationMeta } from "../../lib/api-response.js";
import { revokeAllSessions } from "../auth/auth.service.js";
import { UserModel, type User } from "../users/user.model.js";
import { toPublicUser, type PublicUser } from "../users/user.presenter.js";
import type { ListManagersQuery, UpdateManagerStatusInput } from "./admin.validation.js";

export interface ManagerListResult {
  managers: PublicUser[];
  meta: PaginationMeta;
}

/** Escapes user input before it is embedded in a MongoDB regular expression. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface ManagerFilter {
  role: "manager";
  status?: User["status"];
  $or?: Array<{ name: RegExp } | { email: RegExp }>;
}

export async function listManagers(query: ListManagersQuery): Promise<ManagerListResult> {
  const filter: ManagerFilter = { role: "manager" };
  if (query.status) filter.status = query.status;

  if (query.search) {
    // RegExp instances (not operator objects) keep working with Mongoose's
    // sanitizeFilter, which wraps plain objects that contain `$` keys.
    const pattern = new RegExp(escapeRegExp(query.search), "i");
    filter.$or = [{ name: pattern }, { email: pattern }];
  }

  const skip = (query.page - 1) * query.limit;
  const [docs, total] = await Promise.all([
    UserModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(query.limit).lean(),
    UserModel.countDocuments(filter),
  ]);

  return {
    managers: docs.map((doc) => toPublicUser(doc)),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

/**
 * Activates or deactivates a manager account. Deactivation bumps tokenVersion
 * and revokes every session so existing access/refresh tokens stop working
 * immediately. Calling it with the current status is an idempotent no-op.
 */
export async function updateManagerStatus(
  id: string,
  status: UpdateManagerStatusInput["status"],
): Promise<PublicUser> {
  const manager = await UserModel.findOne({ _id: id, role: "manager" });
  if (!manager) {
    throw new AppError(404, "MANAGER_NOT_FOUND", "Manager not found.");
  }

  if (manager.status === status) {
    return toPublicUser(manager);
  }

  manager.status = status;
  const deactivating = status === "inactive";
  if (deactivating) {
    manager.tokenVersion += 1;
  }
  await manager.save();

  if (deactivating) {
    await revokeAllSessions(manager._id);
  }

  return toPublicUser(manager);
}
