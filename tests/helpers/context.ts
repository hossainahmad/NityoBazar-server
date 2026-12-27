import { inject } from "vitest";

/**
 * Reads a value provided by tests/global-setup.ts via `project.provide`.
 * Returns undefined when the context is unavailable or the key is missing.
 */
export function injectTestValue(key: string): string | undefined {
  try {
    const read = inject as unknown as (name: string) => unknown;
    const value = read(key);
    return typeof value === "string" && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export function injectMongoUri(): string | undefined {
  return injectTestValue("mongoUri");
}
