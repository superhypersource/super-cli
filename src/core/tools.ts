import { access } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  CoreToolDefinition,
  DoctorCheck,
  DoctorReport,
  ToolContext,
  ToolExecutionResult,
} from "../types.ts";

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function resolveTargetDir(rawPath: unknown, fallbackCwd: string): string {
  if (typeof rawPath === "string" && rawPath.trim().length > 0) {
    return resolve(fallbackCwd, rawPath.trim());
  }
  return fallbackCwd;
}

/**
 * Canonical registry of capabilities exposed identically by both CLI and MCP.
 */
export const CORE_TOOLS: readonly CoreToolDefinition[] = [
  {
    name: "super_status",
    cliCommand: "status",
    description: "Report super-cli runtime version, active backend (TS/Rust), and workspace path.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async execute(_args, ctx): Promise<ToolExecutionResult> {
      const info = ctx.backend.getInfo(ctx.cwd);
      return {
        ok: true,
        summary: `${info.name} v${info.version} (${info.backend}) on Node ${info.nodeVersion}`,
        data: info,
      };
    },
  },
  {
    name: "super_doctor",
    cliCommand: "doctor",
    description: "Check Super & Hyper Open-Source repo readiness (AGENTS.md, LICENSE, design/, .gitignore).",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target repository directory to inspect (defaults to current working directory).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const targetDir = resolveTargetDir(args.path, ctx.cwd);
      const requiredEntries = ["AGENTS.md", "LICENSE", ".gitignore", "design"];

      const checks: DoctorCheck[] = await Promise.all(
        requiredEntries.map(async (entry) => {
          const exists = await pathExists(resolve(targetDir, entry));
          return {
            name: entry,
            ok: exists,
            detail: exists ? "present" : "missing",
          };
        }),
      );

      const healthy = checks.every((check) => check.ok);
      const report: DoctorReport = {
        targetDir,
        backend: ctx.backend.id,
        checks,
        healthy,
      };

      const passedCount = checks.filter((c) => c.ok).length;
      return {
        ok: healthy,
        summary: `Doctor: ${passedCount}/${checks.length} Manifesto checks passed in ${targetDir}`,
        data: report,
      };
    },
  },
  {
    name: "super_secret_scan",
    cliCommand: "scan",
    description: "Run a dry-run local secret scan across files in a workspace directory.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target directory to scan for accidental secrets (defaults to current working directory).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const targetDir = resolveTargetDir(args.path, ctx.cwd);
      const report = await ctx.backend.scanSecrets(targetDir);
      return {
        ok: report.passed,
        summary: report.passed
          ? `Secret scan passed (${report.filesScanned} files scanned, 0 findings)`
          : `Secret scan flagged ${report.findings.length} finding(s) across ${report.filesScanned} files`,
        data: report,
      };
    },
  },
];

export function findToolByName(name: string): CoreToolDefinition | undefined {
  return CORE_TOOLS.find((tool) => tool.name === name);
}

export function findToolByCliCommand(command: string): CoreToolDefinition | undefined {
  return CORE_TOOLS.find((tool) => tool.cliCommand === command);
}

export async function executeCoreTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolExecutionResult> {
  const tool = findToolByName(name);
  if (!tool) {
    throw new Error(`Unknown tool: ${name}`);
  }
  return tool.execute(args, ctx);
}
