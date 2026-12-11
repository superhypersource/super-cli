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
 * Returns true if candidatePath is equal to or strictly inside rootPath.
 * Both paths should already be canonicalized.
 */
export function isWithinRoot(candidatePath: string, rootPath: string): boolean {
  const rel = relative(rootPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolves a caller-supplied path against baseDir and enforces canonical
 * containment within baseDir (including symlink resolution on existing parents).
 */
export async function resolveContainedPath(
  rawPath: unknown,
  baseDir: string,
  label = "path",
): Promise<string> {
  const canonicalBase = await resolveCanonicalPath(baseDir);
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    return canonicalBase;
  }

  const candidate = resolve(canonicalBase, rawPath.trim());
  const canonicalCandidate = await resolveCanonicalPath(candidate);
  if (!isWithinRoot(canonicalCandidate, canonicalBase)) {
    throw new Error(
      `Invalid ${label}: "${rawPath}" resolves outside the allowed workspace root (${canonicalBase}).`,
    );
  }
  return canonicalCandidate;
}
