import type { Types } from "mongoose";

import type { AuthProvider, User, UserAddress, UserRole, UserStatus } from "./user.model.js";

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

/** Saved delivery address shape returned only by the profile endpoints. */
export interface ProfileAddress {
  id: string;
  label: string;
  recipient: string;
  phone: string;
  address: string;
  area: string | null;
  city: string;
  postcode: string | null;
  isDefault: boolean;
}

/** Extended profile shape for `/api/users/me`; `/api/auth/me` keeps PublicUser. */
export interface UserProfile extends PublicUser {
  addresses: ProfileAddress[];
  updatedAt: string;
}

export type UserProfileSource = PublicUserSource & {
  addresses?: UserAddress[];
  updatedAt?: Date | string;
};

export function toUserProfile(user: UserProfileSource): UserProfile {
  const updatedAtSource = user.updatedAt ?? user.createdAt;
  const updatedAt = updatedAtSource instanceof Date ? updatedAtSource : new Date(updatedAtSource);

  return {
    ...toPublicUser(user),
    addresses: (user.addresses ?? []).map((address, index) => ({
      id: address._id ? address._id.toString() : `address-${index + 1}`,
      label: address.label,
      recipient: address.recipient,
      phone: address.phone,
      address: address.address,
      area: address.area ?? null,
      city: address.city,
      postcode: address.postcode ?? null,
      isDefault: Boolean(address.isDefault),
    })),
    updatedAt: updatedAt.toISOString(),
  };
}
