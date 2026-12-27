import type { Types } from "mongoose";

import type { AuthProvider, User, UserRole, UserStatus } from "./user.model.js";

/** Safe user representation returned by the API. Never includes passwordHash. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  provider: AuthProvider;
  photoUrl: string | null;
  phone: string | null;
  createdAt: string;
}

export type PublicUserSource = Pick<
  User,
  "name" | "email" | "role" | "status" | "provider" | "photoUrl" | "phone" | "createdAt"
> & { _id: Types.ObjectId | string };

export function toPublicUser(user: PublicUserSource): PublicUser {
  const createdAt = user.createdAt instanceof Date ? user.createdAt : new Date(user.createdAt);

  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    provider: user.provider,
    photoUrl: user.photoUrl ?? null,
    phone: user.phone ?? null,
    createdAt: createdAt.toISOString(),
  };
}
