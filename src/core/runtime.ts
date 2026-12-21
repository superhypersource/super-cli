import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import type {
  RuntimeBackend,
  RuntimeBackendId,
  RuntimeInfo,
  SecretFinding,
  SecretScanReport,
  SecretSeverity,
} from "../types.ts";

export const CLI_NAME = "super-cli";
export const CLI_VERSION = "0.1.0";

const SKIPPED_DIRS = new Set([".git", "node_modules", "dist", "target", "coverage"]);

interface SecretRule {
  name: string;
  ruleId: string;
  title: string;
  severity: SecretSeverity;
  pattern: RegExp;
  remediation: string;
}

export const SECRET_RULES: readonly SecretRule[] = [
  {
    name: "github-token",
    ruleId: "HYP-SEC-001",
    title: "GitHub Personal Access Token",
    severity: "CRITICAL",
    pattern: /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g,
    remediation: "Revoke token in GitHub Settings and load via process.env.GITHUB_TOKEN.",
  },
  {
    name: "aws-access-key",
    ruleId: "HYP-SEC-002",
    title: "AWS Access Key Identifier",
    severity: "CRITICAL",
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    remediation: "Rotate IAM credentials immediately and use short-lived OIDC/STS roles.",
  },
  {
    name: "stripe-live-key",
    ruleId: "HYP-SEC-003",
    title: "Live API Secret Key",
    severity: "CRITICAL",
    pattern: /\bsk_live_[A-Za-z0-9]{16,}\b/g,
    remediation: "Remove hardcoded live key from source and store in an encrypted secret manager.",
  },
  {
    name: "google-api-key",
    ruleId: "HYP-SEC-004",
    title: "Google / Gemini API Key Pattern",
    severity: "HIGH",
    pattern: /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
    remediation: "Move API key to runtime environment variable and restrict key scope.",
  },
  {
    name: "private-key-header",
    ruleId: "HYP-SEC-005",
    title: "PEM Private Key Material",
    severity: "CRITICAL",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
    remediation: "Never commit private key material; use ssh-agent or external KMS.",
  },
  {
    name: "high-entropy-credential",
    ruleId: "HYP-SEC-006",
    title: "High-Entropy Credential Assignment",
    severity: "WARN",
    pattern: /(?:API_KEY|SECRET|TOKEN|AUTH_TOKEN|PASSWORD)\s*[:=]\s*["']([A-Za-z0-9+/_=-]{20,})["']/gi,
    remediation: "Replace literal credential with an environment variable placeholder.",
  },
];

export function shannonEntropy(input: string): number {
  if (!input) return 0;
  const freq = new Map<string, number>();
  for (const ch of input) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  const len = input.length;
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  const rounded = Number(entropy.toFixed(2));
  return rounded === 0 ? 0 : rounded;
}

const COMBINED_SECRET_PATTERN = new RegExp(
  SECRET_RULES.map((rule) => `(?:${rule.pattern.source})`).join("|"),
  "i",
);

function redactMatch(match: string): string {
  if (match.length <= 8) return "****";
  return `${match.slice(0, 4)}****${match.slice(-4)}`;
}

function isIgnoredCandidate(candidate: string): boolean {
  return (
    candidate.includes("****") ||
    candidate.includes("EXAMPLE") ||
    candidate.includes("PLACEHOLDER")
  );
}

export function scanLineForSecrets(
  lineText: string,
  file: string,
  lineNo: number,
): SecretFinding[] {
  const hits: SecretFinding[] = [];
  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.pattern.exec(lineText)) !== null) {
      const candidate = match[1] ?? match[0];
      const entropy = shannonEntropy(candidate);
      if (rule.ruleId === "HYP-SEC-006" && entropy < 3.4) continue;
      if (isIgnoredCandidate(candidate)) continue;
      hits.push({
        file,
        line: lineNo,
        rule: rule.name,
        ruleId: rule.ruleId,
        title: rule.title,
        severity: rule.severity,
        entropy,
        preview: redactMatch(candidate),
        remediation: rule.remediation,
      });
    }
  }
  return hits;
}

async function collectFiles(rootDir: string, currentDir: string, out: string[]): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(rootDir, fullPath, out);
    } else if (entry.isFile()) {
      out.push(fullPath);
    }
  }
}

interface NativeSuperCliAddon {
  backendId?: () => string;
  scanDirectory: (targetDir: string) => SecretScanReport;
  scanTextForSecrets?: (text: string, file: string) => SecretFinding[];
}

export interface CreateRuntimeBackendOptions {
  nativeAddonPath?: string;
  forceBackend?: RuntimeBackendId;
}

function tryLoadNativeAddon(options?: CreateRuntimeBackendOptions): NativeSuperCliAddon | null {
  const forced = options?.forceBackend ?? (process.env.SUPER_CLI_BACKEND as RuntimeBackendId | undefined);
  if (forced === "phase1-ts") {
    return null;
  }

  const req = createRequire(import.meta.url);
  const candidates: string[] = [];
  if (options?.nativeAddonPath) {
    candidates.push(options.nativeAddonPath);
  } else if (process.env.SUPER_CLI_NATIVE_PATH) {
    candidates.push(process.env.SUPER_CLI_NATIVE_PATH);
  } else {
    candidates.push("../../native/super_cli_native.node");
  }

  for (const candidate of candidates) {
    try {
      const mod = req(candidate) as Partial<NativeSuperCliAddon> | null;
      if (mod && typeof mod.scanDirectory === "function") {
        return mod as NativeSuperCliAddon;
      }
    } catch {
      // Missing or incompatible native addon; fall back to phase1-ts.
    }
  }
  return null;
}

function createPhase1TsBackend(): RuntimeBackend {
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
      const files: string[] = [];
      await collectFiles(targetDir, targetDir, files);

      const relEntries = files
        .map((filePath) => ({
          relPath: relative(targetDir, filePath).replaceAll("\\", "/"),
          filePath,
        }))
        .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

      let scannedLines = 0;
      const findings: SecretFinding[] = [];
      for (const { relPath, filePath } of relEntries) {
        if (/^\.env(\.|$)/.test(relPath.split("/").pop() ?? "") && !relPath.endsWith(".env.example")) {
          findings.push({
            file: relPath,
            line: 1,
            rule: "dotenv-file",
            ruleId: "SUP-SEC-ENV",
            title: "Dotenv Configuration File",
            severity: "HIGH",
            entropy: 0,
            preview: ".env file present",
            remediation: "Remove .env files from version control and commit only .env.example.",
          });
          continue;
        }

        const content = await readFile(filePath, "utf8").catch(() => null);
        if (content === null || content.includes("\u0000")) continue;
        if (!COMBINED_SECRET_PATTERN.test(content)) {
          let lineCount = 1;
          for (
            let idx = content.indexOf("\n");
            idx !== -1;
            idx = content.indexOf("\n", idx + 1)
          ) {
            lineCount += 1;
          }
          scannedLines += lineCount;
          continue;
        }

        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          scannedLines += 1;
          findings.push(...scanLineForSecrets(lines[i], relPath, i + 1));
        }
      }

      const criticalCount = findings.filter((f) => f.severity === "CRITICAL").length;
      const highCount = findings.filter((f) => f.severity === "HIGH").length;
      const warnCount = findings.filter((f) => f.severity === "WARN").length;

      return {
        targetDir,
        backend: "phase1-ts",
        filesScanned: relEntries.length,
        scannedLines,
        criticalCount,
        highCount,
        warnCount,
        findings,
        passed: criticalCount === 0 && highCount === 0,
      };
    },
  };
}

/**
 * Runtime backend factory.
 * Probes the optional MIT-licensed `phase2-rust` napi-rs native addon before falling back to `phase1-ts`.
 */
export function createRuntimeBackend(options?: CreateRuntimeBackendOptions): RuntimeBackend {
  const nativeAddon = tryLoadNativeAddon(options);
  if (nativeAddon) {
    return {
      id: "phase2-rust",

      getInfo(cwd: string): RuntimeInfo {
        return {
          name: CLI_NAME,
          version: CLI_VERSION,
          backend: "phase2-rust",
          nodeVersion: process.version,
          platform: process.platform,
          arch: process.arch,
          cwd,
        };
      },

      async scanSecrets(targetDir: string): Promise<SecretScanReport> {
        return nativeAddon.scanDirectory(targetDir);
      },
    };
  }

  return createPhase1TsBackend();
}
