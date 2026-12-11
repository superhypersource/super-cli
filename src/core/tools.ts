import { access, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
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
  {
    name: "super_mesh",
    cliCommand: "mesh",
    description:
      "Inspect the superhypersource Neural Mesh across sibling repos (hypergit, repostitch, devstack-box, super-cli) for MCP readiness, Manifesto health, and cross-repo synergy.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the super-oss organization folder (auto-detected from cwd or parent if omitted).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const explicitDir = typeof args.path === "string" && args.path.trim() ? resolve(ctx.cwd, args.path.trim()) : null;
      const candidates = explicitDir ? [explicitDir] : [ctx.cwd, dirname(ctx.cwd)];

      let orgRoot = ctx.cwd;
      for (const candidate of candidates) {
        if (
          (await pathExists(resolve(candidate, "super-cli"))) ||
          (await pathExists(resolve(candidate, "repostitch"))) ||
          (await pathExists(resolve(candidate, "hypergit")))
        ) {
          orgRoot = candidate;
          break;
        }
      }

      const ROLE_MAP: Record<string, { role: string; powers: string[]; mcpEntry: string[] }> = {
        "super-cli": {
          role: "Central Nervous System (Diagnostics, Doctor & Mesh Router)",
          powers: ["repostitch", "hypergit", "devstack-box"],
          mcpEntry: ["src/mcp/server.ts"],
        },
        hypergit: {
          role: "Memory & Safety Cortex (Git DAG, Diff, PR Review & Secret Gates)",
          powers: ["super-cli", "repostitch", "devstack-box"],
          mcpEntry: ["mcp/server.ts", "dist-cli/mcp/server.js"],
        },
        repostitch: {
          role: "Creation & UI Cortex (Multi-Repo Canvas, WebContainers & Possibility Engine)",
          powers: ["devstack-box", "hypergit"],
          mcpEntry: ["bin/repostitch.mjs", "src/services/containerBundler.ts"],
        },
        "devstack-box": {
          role: "Deployment & Container Hands (Idea Planner, Business Packs & Docker Studio)",
          powers: ["repostitch", "super-cli"],
          mcpEntry: ["src/mcp.js"],
        },
        ".github": {
          role: "Org Constitution (Manifesto, Shared Identity & Open-Design Standards)",
          powers: ["super-cli", "hypergit", "repostitch", "devstack-box"],
          mcpEntry: ["MANIFESTO.md"],
        },
      };

      const entries = await readdir(orgRoot, { withFileTypes: true }).catch(() => []);
      const repoDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

      const nodes = await Promise.all(
        repoDirs.map(async (name) => {
          const dir = resolve(orgRoot, name);
          const meta = ROLE_MAP[name] ?? {
            role: "Ecosystem Module",
            powers: [],
            mcpEntry: ["src/mcp/server.ts", "src/mcp.js", "mcp/server.ts"],
          };
          const [hasAgents, hasLicense, hasGitignore, hasDesign, mcpPresent] = await Promise.all([
            pathExists(resolve(dir, "AGENTS.md")),
            pathExists(resolve(dir, "LICENSE")),
            pathExists(resolve(dir, ".gitignore")),
            pathExists(resolve(dir, "design")),
            Promise.all(meta.mcpEntry.map((p) => pathExists(resolve(dir, p)))).then((arr) =>
              arr.some(Boolean)
            ),
          ]);

          return {
            name,
            path: dir,
            role: meta.role,
            powers: meta.powers,
            mcpReady: mcpPresent,
            manifestoReady: hasAgents && hasLicense && hasGitignore && hasDesign,
            checks: { agents: hasAgents, license: hasLicense, gitignore: hasGitignore, design: hasDesign },
          };
        }),
      );

      const mcpNodes = nodes.filter((n) => n.mcpReady).length;
      const manifestoNodes = nodes.filter((n) => n.manifestoReady).length;
      const nextActions = nodes
        .filter((n) => !n.manifestoReady || !n.mcpReady)
        .map((n) =>
          `${n.name}: ${!n.mcpReady ? "add MCP/bridge entry" : ""}${!n.mcpReady && !n.manifestoReady ? " + " : ""}${!n.manifestoReady ? "add missing AGENTS.md/LICENSE/.gitignore/design" : ""}`
        );

      return {
        ok: nodes.length > 0 && mcpNodes >= 2,
        summary: `Neural Mesh: ${nodes.length} nodes discovered in ${orgRoot} (${mcpNodes} MCP/bridge-ready, ${manifestoNodes} Manifesto-ready)`,
        data: {
          orgRoot,
          nodeCount: nodes.length,
          mcpReadyCount: mcpNodes,
          manifestoReadyCount: manifestoNodes,
          nodes,
          nextActions,
        },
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
