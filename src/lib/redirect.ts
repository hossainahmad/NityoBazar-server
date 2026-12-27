export const DEFAULT_NEXT_PATH = "/";

const MAX_NEXT_PATH_LENGTH = 300;
// Control characters (including CR/LF) must never reach a redirect target.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Validates an intended post-login path. Only same-origin relative paths are
 * accepted: anything that could become an open redirect (absolute URLs,
 * protocol-relative `//host`, backslash tricks, encoded control characters) or
 * that points back into API/asset namespaces falls back to `/`.
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_NEXT_PATH;

  const candidate = value.trim();
  if (candidate.length === 0 || candidate.length > MAX_NEXT_PATH_LENGTH) return DEFAULT_NEXT_PATH;
  if (!candidate.startsWith("/") || candidate.startsWith("//")) return DEFAULT_NEXT_PATH;
  if (candidate.includes("\\") || CONTROL_CHARACTERS.test(candidate)) return DEFAULT_NEXT_PATH;
  if (candidate === "/api" || candidate.startsWith("/api/") || candidate.startsWith("/api?")) {
    return DEFAULT_NEXT_PATH;
  }
  if (candidate === "/_next" || candidate.startsWith("/_next/")) return DEFAULT_NEXT_PATH;

  return candidate;
}
