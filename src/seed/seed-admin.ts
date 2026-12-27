import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import { AppError } from "../lib/app-error.js";
import { parseSeedAdminEnv, seedAdmin, type SeedAdminInput } from "./seed-admin.service.js";

function reportSeedEnvError(error: AppError): void {
  const details = error.details as { issues?: { path: string; message: string }[] } | undefined;
  console.error("Admin seed configuration is invalid:");
  for (const issue of details?.issues ?? []) {
    console.error(`  - ${issue.path}: ${issue.message}`);
  }
}

async function main(): Promise<void> {
  let input: SeedAdminInput;
  try {
    input = parseSeedAdminEnv(process.env);
  } catch (error) {
    if (error instanceof AppError) {
      reportSeedEnvError(error);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  await connectDatabase(env.MONGODB_URI);
  try {
    const result = await seedAdmin(input);
    if (result.created) {
      console.log(`Admin account created: ${result.user.email}`);
    } else if (result.updated) {
      console.log(`Admin account updated: ${result.user.email}`);
    } else {
      console.log(`Admin account already up to date: ${result.user.email}`);
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  if (error instanceof AppError) {
    console.error(`Admin seed failed: ${error.message}`);
  } else {
    console.error(`Admin seed failed: ${error instanceof Error ? error.message : "Unknown error"}`);
  }
  process.exitCode = 1;
});
