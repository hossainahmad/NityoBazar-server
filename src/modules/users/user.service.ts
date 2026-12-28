import { AppError } from "../../lib/app-error.js";
import { hashPassword, verifyPassword } from "../../lib/password.js";
import { revokeAllSessions } from "../auth/auth.service.js";
import { UserModel } from "./user.model.js";
import { toUserProfile, type UserProfile } from "./user.presenter.js";
import type {
  ChangePasswordInput,
  UpdateAddressesInput,
  UpdateProfileInput,
} from "./user.validation.js";

function profileNotFound(): AppError {
  return new AppError(404, "PROFILE_NOT_FOUND", "Your profile could not be found.");
}

export async function getUserProfile(userId: string): Promise<UserProfile> {
  const user = await UserModel.findById(userId).lean();
  if (!user) throw profileNotFound();
  return toUserProfile(user);
}

export async function updateUserProfile(
  userId: string,
  input: UpdateProfileInput,
): Promise<UserProfile> {
  const update: Record<string, unknown> = {};
  if (input.name !== undefined) update.name = input.name;
  if (input.photoUrl !== undefined) update.photoUrl = input.photoUrl;
  if (input.phone !== undefined) update.phone = input.phone;

  const user = await UserModel.findByIdAndUpdate(
    userId,
    { $set: update },
    { returnDocument: "after", runValidators: true },
  ).lean();

  if (!user) throw profileNotFound();
  return toUserProfile(user);
}

export async function updateUserAddresses(
  userId: string,
  input: UpdateAddressesInput,
): Promise<UserProfile> {
  const addresses = input.addresses.map((address) => ({
    label: address.label,
    recipient: address.recipient,
    phone: address.phone,
    address: address.address,
    ...(address.area !== undefined ? { area: address.area } : {}),
    city: address.city,
    ...(address.postcode !== undefined ? { postcode: address.postcode } : {}),
    isDefault: address.isDefault,
  }));

  // Keep exactly one default whenever at least one address is saved.
  if (addresses.length > 0 && !addresses.some((address) => address.isDefault)) {
    const first = addresses[0];
    if (first) first.isDefault = true;
  }

  const user = await UserModel.findByIdAndUpdate(
    userId,
    { $set: { addresses } },
    { returnDocument: "after", runValidators: true },
  ).lean();

  if (!user) throw profileNotFound();
  return toUserProfile(user);
}

export async function changeUserPassword(
  userId: string,
  input: ChangePasswordInput,
): Promise<void> {
  const user = await UserModel.findById(userId).select("+passwordHash");
  if (!user) throw profileNotFound();

  if (!user.passwordHash) {
    throw new AppError(
      400,
      "PASSWORD_NOT_SET",
      "This account signs in with Google and does not have a password to change.",
    );
  }

  const matches = await verifyPassword(input.currentPassword, user.passwordHash);
  if (!matches) {
    throw new AppError(400, "INVALID_CURRENT_PASSWORD", "Your current password is incorrect.");
  }

  const passwordHash = await hashPassword(input.newPassword);
  const updated = await UserModel.findOneAndUpdate(
    { _id: userId, status: "active" },
    { $set: { passwordHash }, $inc: { tokenVersion: 1 } },
    { returnDocument: "after" },
  );

  if (!updated) throw profileNotFound();
  await revokeAllSessions(updated._id);
}
