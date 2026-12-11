import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type {
  RuntimeBackend,
  RuntimeInfo,
  SecretFinding,
  SecretScanReport,
} from "../types.ts";

export const CLI_NAME = "super-cli";
export const CLI_VERSION = "0.1.0";

const SKIPPED_DIRS = new Set([".git", "node_modules", "dist", "target", "coverage"]);
const DIR_WALK_CONCURRENCY = 24;
const FILE_SCAN_CONCURRENCY = 24;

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

const RULE_ORDER = new Map<string, number>([
  ["dotenv-file", -1],
  ...SECRET_RULES.map((rule, index): [string, number] => [rule.name, index]),
]);

function compareFindings(a: SecretFinding, b: SecretFinding): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  const ruleA = RULE_ORDER.get(a.rule) ?? SECRET_RULES.length;
  const ruleB = RULE_ORDER.get(b.rule) ?? SECRET_RULES.length;
  if (ruleA !== ruleB) return ruleA - ruleB;
  return a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0;
}

function redactMatch(match: string): string {
  if (match.length <= 8) return "***";
  return `${match.slice(0, 4)}...${match.slice(-4)}`;
}

async function collectFiles(rootDir: string, concurrency: number = DIR_WALK_CONCURRENCY): Promise<string[]> {
  const limit = Math.max(1, concurrency);
  const files: string[] = [];
  const queue: string[] = [rootDir];
  let active = 0;
  let failed = false;

  return new Promise<string[]>((resolve, reject) => {
    const pump = (): void => {
      if (failed) return;
      while (active < limit && queue.length > 0) {
        const currentDir = queue.pop()!;
        active += 1;
        readdir(currentDir, { withFileTypes: true }).then(
          (entries) => {
            if (failed) return;
            for (const entry of entries) {
              if (SKIPPED_DIRS.has(entry.name)) continue;
              const fullPath = join(currentDir, entry.name);
              if (entry.isDirectory()) {
                queue.push(fullPath);
              } else if (entry.isFile()) {
                files.push(fullPath);
              }
            }
            active -= 1;
            if (queue.length === 0 && active === 0) {
              resolve(files);
            } else {
              pump();
            }
          },
          (err) => {
            if (!failed) {
              failed = true;
              reject(err);
            }
          },
        );
      }
    };

    pump();
  });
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

    async scanSecrets(targetDir: string): Promise<SecretScanReport> {
      const files = await collectFiles(targetDir, DIR_WALK_CONCURRENCY);

      const findings: SecretFinding[] = [];
      const workerCount = Math.min(FILE_SCAN_CONCURRENCY, files.length);
      let nextIndex = 0;

      const workers = Array.from({ length: workerCount }, async () => {
        while (nextIndex < files.length) {
          const filePath = files[nextIndex];
          nextIndex += 1;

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

          const raw = await readFile(filePath).catch(() => null);
          if (raw === null || raw.includes(0)) continue;

          const content = raw.toString("utf8");
          let matchingRules: SecretRule[] | null = null;
          for (const rule of SECRET_RULES) {
            if (rule.pattern.test(content)) {
              if (matchingRules === null) matchingRules = [];
              matchingRules.push(rule);
            }
          }
          if (matchingRules === null) continue;

          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            const lineText = lines[i];
            for (const rule of matchingRules) {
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
      });

      await Promise.all(workers);
      findings.sort(compareFindings);

      return {
        targetDir,
        backend: "phase1-ts",
        filesScanned: files.length,
        findings,
        passed: findings.length === 0,
      };
    },
  };
}
