import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

/**
 * Resolves the real filesystem path for a target that may not yet exist by
 * calling realpath() on the deepest existing ancestor and re-appending the
 * remaining segments.
 */
export async function resolveRealPath(targetPath: string): Promise<string> {
  const absolute = resolve(targetPath);
  const missingSegments: string[] = [];
  let current = absolute;

  while (true) {
    try {
      const realExisting = await realpath(current);
      return missingSegments.length > 0
        ? resolve(realExisting, ...missingSegments.reverse())
        : realExisting;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw err;
      }
      const parent = dirname(current);
      if (parent === current) {
        return absolute;
      }
      missingSegments.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Returns true if candidateRealPath is equal to or strictly inside baseRealPath.
 */
export function isPathWithinBase(candidateRealPath: string, baseRealPath: string): boolean {
  const rel = relative(baseRealPath, candidateRealPath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Validates that rawPath (resolved relative to cwd) resolves inside allowedBaseDir
 * after following symlinks on all existing path components.
 */
export async function assertPathWithinBase(
  rawPath: string,
  cwd: string,
  allowedBaseDir: string,
  label: string,
): Promise<string> {
  if (rawPath.includes("\0")) {
    throw new Error(`Invalid ${label}: path contains null byte.`);
  }
  const baseRealPath = await resolveRealPath(allowedBaseDir);
  const candidatePath = resolve(cwd, rawPath.trim());
  const candidateRealPath = await resolveRealPath(candidatePath);
  if (!isPathWithinBase(candidateRealPath, baseRealPath)) {
    throw new Error(
      `Invalid ${label}: resolved path "${candidateRealPath}" escapes allowed workspace "${baseRealPath}".`,
    );
  }
  return candidateRealPath;
}
