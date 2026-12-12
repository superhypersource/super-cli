import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type {
  ExecutionBudget,
  RuntimeBackend,
  RuntimeInfo,
  SecretFinding,
  SecretScanReport,
  TerminationReason,
} from "../types.ts";

export const CLI_NAME = "super-cli";
export const CLI_VERSION = "0.1.0";
export const DEFAULT_SCAN_MAX_DEPTH = 16;
export const DEFAULT_SCAN_MAX_FILES = 10_000;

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

interface CollectFilesState {
  files: string[];
  maxDepth: number;
  maxFiles: number;
  truncated: boolean;
  aborted: boolean;
  signal?: AbortSignal;
}

function isTimeoutAbort(signal?: AbortSignal): boolean {
  const reason = signal?.reason;
  return Boolean(
    reason instanceof Error && reason.name === "TimeoutError",
  );
}

async function collectFiles(
  currentDir: string,
  depth: number,
  state: CollectFilesState,
): Promise<void> {
  if (state.signal?.aborted) {
    state.aborted = true;
    return;
  }
  if (state.files.length >= state.maxFiles) {
    state.truncated = true;
    return;
  }

  const entries = await readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (state.signal?.aborted) {
      state.aborted = true;
      return;
    }
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (depth >= state.maxDepth) {
        state.truncated = true;
        continue;
      }
      await collectFiles(fullPath, depth + 1, state);
    } else if (entry.isFile()) {
      if (state.files.length >= state.maxFiles) {
        state.truncated = true;
        return;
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

    async scanSecrets(
      targetDir: string,
      options?: Pick<ExecutionBudget, "maxDepth" | "maxFiles" | "signal">,
    ): Promise<SecretScanReport> {
      const maxDepth =
        typeof options?.maxDepth === "number" && Number.isInteger(options.maxDepth) && options.maxDepth >= 0
          ? options.maxDepth
          : DEFAULT_SCAN_MAX_DEPTH;
      const maxFiles =
        typeof options?.maxFiles === "number" && Number.isInteger(options.maxFiles) && options.maxFiles >= 0
          ? options.maxFiles
          : DEFAULT_SCAN_MAX_FILES;

      const state: CollectFilesState = {
        files: [],
        maxDepth,
        maxFiles,
        truncated: false,
        aborted: false,
        signal: options?.signal,
      };
      await collectFiles(targetDir, 0, state);

      const findings: SecretFinding[] = [];
      let filesScanned = 0;
      for (const filePath of state.files) {
        if (state.signal?.aborted) {
          state.aborted = true;
          break;
        }
        filesScanned += 1;
        const relPath = relative(targetDir, filePath).replaceAll("\\", "/");
        if (/^\.env(\.|$)/.test(relPath.split("/").pop() ?? "") && !relPath.endsWith(".env.example")) {
          findings.push({
            file: relPath,
            line: 1,
            rule: "dotenv-file",
            preview: ".env file present",
          });
          continue;
        }

        const content = await readFile(filePath, "utf8").catch(() => null);
        if (content === null || content.includes("\u0000")) continue;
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

      let terminationReason: TerminationReason = "completed";
      if (state.aborted) {
        terminationReason = isTimeoutAbort(state.signal) ? "timed_out" : "aborted";
      } else if (state.truncated) {
        terminationReason = "budget_exceeded";
      }

      return {
        targetDir,
        backend: "phase1-ts",
        filesScanned,
        findings,
        passed: findings.length === 0 && !state.aborted,
        truncated: state.truncated,
        terminationReason,
      };
    },
  };
}
