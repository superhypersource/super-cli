import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type {
  RuntimeBackend,
  RuntimeInfo,
  SecretFinding,
  SecretScanLimits,
  SecretScanOptions,
  SecretScanReport,
  SecretScanSkippedByReason,
} from "../types.ts";

export const CLI_NAME = "super-cli";
export const CLI_VERSION = "0.1.0";

export const DEFAULT_MAX_SCAN_DEPTH = 16;
export const DEFAULT_MAX_SCAN_FILES = 5000;
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

const SKIPPED_DIRS = new Set([".git", "node_modules", "dist", "target", "coverage"]);

interface SecretRule {
  name: string;
  pattern: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  { name: "github-token", pattern: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { name: "aws-access-key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "private-key-header", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "generic-bearer-secret", pattern: /\b(sk-[A-Za-z0-9]{24,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/ },
];

const COMBINED_SECRET_PATTERN = new RegExp(
  SECRET_RULES.map((rule) => `(?:${rule.pattern.source})`).join("|"),
);

function redactMatch(match: string): string {
  if (match.length <= 8) return "***";
  return `${match.slice(0, 4)}...${match.slice(-4)}`;
}

function resolveScanLimits(options?: SecretScanOptions): SecretScanLimits {
  const maxDepth =
    typeof options?.maxDepth === "number" && Number.isInteger(options.maxDepth) && options.maxDepth >= 0
      ? options.maxDepth
      : DEFAULT_MAX_SCAN_DEPTH;
  const maxFiles =
    typeof options?.maxFiles === "number" && Number.isInteger(options.maxFiles) && options.maxFiles >= 0
      ? options.maxFiles
      : DEFAULT_MAX_SCAN_FILES;
  const maxFileBytes =
    typeof options?.maxFileBytes === "number" &&
    Number.isInteger(options.maxFileBytes) &&
    options.maxFileBytes >= 0
      ? options.maxFileBytes
      : DEFAULT_MAX_FILE_BYTES;
  return { maxDepth, maxFiles, maxFileBytes };
}

interface CollectState {
  files: string[];
  limits: SecretScanLimits;
  visitedDirs: Set<string>;
  skippedByReason: SecretScanSkippedByReason;
}

async function collectFiles(
  currentDir: string,
  depth: number,
  state: CollectState,
): Promise<void> {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    state.skippedByReason.unreadable += 1;
    return;
  }

  // Sort entries deterministically for reproducible scan bounds
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const fullPath = join(currentDir, entry.name);

    if (entry.isSymbolicLink()) {
      let targetStat;
      let targetRealPath: string;
      try {
        [targetStat, targetRealPath] = await Promise.all([stat(fullPath), realpath(fullPath)]);
      } catch {
        state.skippedByReason.unreadable += 1;
        continue;
      }

      if (targetStat.isDirectory()) {
        if (state.visitedDirs.has(targetRealPath)) {
          state.skippedByReason.symlinkLoop += 1;
          continue;
        }
        if (depth >= state.limits.maxDepth) {
          state.skippedByReason.maxDepth += 1;
          continue;
        }
        state.visitedDirs.add(targetRealPath);
        await collectFiles(fullPath, depth + 1, state);
      } else if (targetStat.isFile()) {
        if (state.files.length >= state.limits.maxFiles) {
          state.skippedByReason.maxFiles += 1;
          continue;
        }
        state.files.push(fullPath);
      }
      continue;
    }

    if (entry.isDirectory()) {
      if (depth >= state.limits.maxDepth) {
        state.skippedByReason.maxDepth += 1;
        continue;
      }
      const realDir = await realpath(fullPath).catch(() => resolve(fullPath));
      if (state.visitedDirs.has(realDir)) {
        state.skippedByReason.symlinkLoop += 1;
        continue;
      }
      state.visitedDirs.add(realDir);
      await collectFiles(fullPath, depth + 1, state);
    } else if (entry.isFile()) {
      if (state.files.length >= state.limits.maxFiles) {
        state.skippedByReason.maxFiles += 1;
        continue;
      }
      state.files.push(fullPath);
    }
  }
}

/**
 * Phase 1 pure-TypeScript runtime backend.
 * Phase 2 will probe an optional napi-rs Rust native module here before falling back.
 */
export function createRuntimeBackend(): RuntimeBackend {
  return {
    id: "phase1-ts",

    getInfo(cwd: string): RuntimeInfo {
      return {
        name: CLI_NAME,
        version: CLI_VERSION,
        backend: "phase1-ts",
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        cwd,
      };
    },

    async scanSecrets(targetDir: string, options?: SecretScanOptions): Promise<SecretScanReport> {
      const limits = resolveScanLimits(options);
      const skippedByReason: SecretScanSkippedByReason = {
        maxDepth: 0,
        maxFiles: 0,
        maxFileBytes: 0,
        symlinkLoop: 0,
        unreadable: 0,
      };
      const rootReal = await realpath(targetDir).catch(() => resolve(targetDir));
      const state: CollectState = {
        files: [],
        limits,
        visitedDirs: new Set([rootReal]),
        skippedByReason,
      };

      await collectFiles(targetDir, 0, state);

      const findings: SecretFinding[] = [];
      let filesScanned = 0;

      for (const filePath of state.files) {
        const relPath = relative(targetDir, filePath).replaceAll("\\", "/");
        if (/^\.env(\.|$)/.test(relPath.split("/").pop() ?? "") && !relPath.endsWith(".env.example")) {
          filesScanned += 1;
          findings.push({
            file: relPath,
            line: 1,
            rule: "dotenv-file",
            preview: ".env file present",
          });
          continue;
        }

        let fileStat;
        try {
          fileStat = await stat(filePath);
        } catch {
          skippedByReason.unreadable += 1;
          continue;
        }

        if (fileStat.size > limits.maxFileBytes) {
          skippedByReason.maxFileBytes += 1;
          continue;
        }

        const content = await readFile(filePath, "utf8").catch(() => null);
        if (content === null) {
          skippedByReason.unreadable += 1;
          continue;
        }
        filesScanned += 1;
        if (content.includes("\u0000")) continue;
        if (!COMBINED_SECRET_PATTERN.test(content)) continue;

        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          const lineText = lines[i];
          for (const rule of SECRET_RULES) {
            const match = rule.pattern.exec(lineText);
            if (match) {
              findings.push({
                file: relPath,
                line: i + 1,
                rule: rule.name,
                preview: redactMatch(match[0]),
              });
            }
          }
        }
      }

      const skippedFiles =
        skippedByReason.maxDepth +
        skippedByReason.maxFiles +
        skippedByReason.maxFileBytes +
        skippedByReason.symlinkLoop +
        skippedByReason.unreadable;
      const truncated =
        skippedByReason.maxDepth > 0 ||
        skippedByReason.maxFiles > 0 ||
        skippedByReason.maxFileBytes > 0;

      return {
        targetDir,
        backend: "phase1-ts",
        filesScanned,
        findings,
        passed: findings.length === 0,
        limits,
        truncated,
        skippedFiles,
        skippedByReason,
      };
    },
  };
}
