import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import { seedCatalogue, type SeedCounts, type SeedCatalogueResult } from "./seed-catalogue.service.js";

function describeCounts(counts: SeedCounts): string {
  return `${counts.created} created, ${counts.updated} updated, ${counts.unchanged} unchanged`;
}

function reportSeedResult(result: SeedCatalogueResult): void {
  console.log("Demo catalogue seeded:");
  console.log(`  categories: ${describeCounts(result.categories)}`);
  console.log(`  stores: ${describeCounts(result.stores)}`);
  console.log(`  products: ${describeCounts(result.products)}`);
  if (
    result.categories.created === 0 &&
    result.categories.updated === 0 &&
    result.stores.created === 0 &&
    result.stores.updated === 0 &&
    result.products.created === 0 &&
    result.products.updated === 0
  ) {
    console.log("Demo catalogue already up to date.");
  }
}

async function main(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);
  try {
    const result = await seedCatalogue();
    reportSeedResult(result);
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(`Catalogue seed failed: ${error instanceof Error ? error.message : "Unknown error"}`);
  process.exitCode = 1;
});
