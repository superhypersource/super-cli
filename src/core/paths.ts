import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

const MAX_SYMLINK_DEPTH = 40;

/**
 * Resolves a path to its canonical form by calling realpath on the deepest
 * existing ancestor (also following dangling symlinks via lstat/readlink)
 * and re-appending any non-existent trailing segments.
 */
export async function resolveCanonicalPath(
  targetPath: string,
  depth = 0,
): Promise<string> {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new Error(`Too many levels of symbolic links while resolving: ${targetPath}`);
  }

  let current = resolve(targetPath);
  const missingSegments: string[] = [];

  while (true) {
    try {
      const realCurrent = await realpath(current);
      if (missingSegments.length === 0) {
        return realCurrent;
      }
      return resolve(realCurrent, ...missingSegments.reverse());
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT") {
        throw err;
      }

      // Check whether `current` itself is a dangling symlink pointing elsewhere.
      try {
        const entryStat = await lstat(current);
        if (entryStat.isSymbolicLink()) {
          const linkTarget = await readlink(current);
          const expanded = resolve(
            dirname(current),
            linkTarget,
            ...missingSegments.reverse(),
          );
          return resolveCanonicalPath(expanded, depth + 1);
        }
      } catch (lstatErr) {
        const lstatCode = (lstatErr as NodeJS.ErrnoException | undefined)?.code;
        if (lstatCode !== "ENOENT") {
          throw lstatErr;
        }
      }

      const parent = dirname(current);
      if (parent === current) {
        return resolve(current, ...missingSegments.reverse());
      }
      missingSegments.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Alias for resolveCanonicalPath for compatibility with callers importing resolveRealPath.
 */
export async function resolveRealPath(targetPath: string): Promise<string> {
  return resolveCanonicalPath(targetPath);
}

/**
 * Returns true if candidateRealPath is equal to or strictly inside baseRealPath.
 * Both paths should already be canonicalized.
 */
export function isPathWithinBase(candidateRealPath: string, baseRealPath: string): boolean {
  const rel = relative(baseRealPath, candidateRealPath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export const isWithinRoot = isPathWithinBase;

/**
 * Validates that rawPath (resolved relative to cwd) resolves inside allowedBaseDir
 * after following symlinks (including dangling symlinks) on all path components.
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
  const baseRealPath = await resolveCanonicalPath(allowedBaseDir);
  const candidatePath = resolve(cwd, rawPath.trim());
  const candidateRealPath = await resolveCanonicalPath(candidatePath);
  if (!isPathWithinBase(candidateRealPath, baseRealPath)) {
    throw new Error(
      `Invalid ${label}: resolved path "${candidateRealPath}" escapes allowed workspace "${baseRealPath}".`,
    );
  }
  return candidateRealPath;
}

/**
 * Resolves a caller-supplied path against baseDir and enforces canonical
 * containment within allowedBaseDir (defaulting to baseDir).
 */
export async function resolveContainedPath(
  rawPath: unknown,
  baseDir: string,
  label = "path",
  allowedBaseDir?: string,
): Promise<string> {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    return resolveCanonicalPath(baseDir);
  }
  return assertPathWithinBase(rawPath, baseDir, allowedBaseDir ?? baseDir, label);
}
