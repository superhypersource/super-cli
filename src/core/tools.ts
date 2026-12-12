import { access, readdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { runForgePipeline } from "./forge.ts";
import { assertPathWithinBase } from "./paths.ts";
import type {
  CoreToolDefinition,
  DoctorCheck,
  DoctorReport,
  ToolContext,
  ToolExecutionResult,
} from "../types.ts";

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

const KNOWN_ORG_REPOS = ["super-cli", "repostitch", "hypergit", "devstack-box"] as const;
const DEFAULT_MCP_ENTRIES = ["src/mcp/server.ts", "src/mcp.js", "mcp/server.ts"] as const;
const MESH_IGNORED_DIRS = new Set([".agents", ".agent", "_agents", ".git", "node_modules"]);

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

async function hasMcpEntry(dir: string, name: string): Promise<boolean> {
  const entries = ROLE_MAP[name]?.mcpEntry ?? [...DEFAULT_MCP_ENTRIES];
  const results = await Promise.all(entries.map((p) => pathExists(resolve(dir, p))));
  return results.some(Boolean);
}

async function isRepositoryRoot(dir: string): Promise<boolean> {
  const markers = ["AGENTS.md", "package.json", ".git", ...DEFAULT_MCP_ENTRIES];
  const checks = await Promise.all(markers.map((marker) => pathExists(resolve(dir, marker))));
  return checks.some(Boolean);
}

async function resolveActiveRepoRoot(startDir: string): Promise<string> {
  let current = resolve(startDir);
  while (true) {
    if (await isRepositoryRoot(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return resolve(startDir);
    }
    current = parent;
  }
}

async function hasKnownOrgRepoChildren(dir: string): Promise<boolean> {
  const checks = await Promise.all(KNOWN_ORG_REPOS.map((repo) => pathExists(resolve(dir, repo))));
  return checks.some(Boolean);
}

async function hasSiblingOrgNodes(orgCandidate: string, activeName: string): Promise<boolean> {
  const entries = await readdir(orgCandidate, { withFileTypes: true }).catch(() => []);
  const siblingDirs = entries
    .filter((e) => e.isDirectory() && !MESH_IGNORED_DIRS.has(e.name) && e.name !== activeName)
    .map((e) => e.name);

  return siblingDirs.some((sibling) =>
    (KNOWN_ORG_REPOS as readonly string[]).includes(sibling),
  );
}

async function inspectMeshNode(dir: string, name: string) {
  const meta = ROLE_MAP[name] ?? {
    role: "Ecosystem Module",
    powers: [],
    mcpEntry: [...DEFAULT_MCP_ENTRIES],
  };
  const [hasAgents, hasLicense, hasGitignore, hasDesign, mcpPresent] = await Promise.all([
    pathExists(resolve(dir, "AGENTS.md")),
    pathExists(resolve(dir, "LICENSE")),
    pathExists(resolve(dir, ".gitignore")),
    pathExists(resolve(dir, "design")),
    hasMcpEntry(dir, name),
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
      const requiredEntries: ReadonlyArray<{ name: string; remediation: string }> = [
        {
          name: "AGENTS.md",
          remediation: "Add an AGENTS.md file documenting repository architecture and contributor guidelines.",
        },
        {
          name: "LICENSE",
          remediation: "Add an open-source LICENSE file (e.g., MIT or Apache-2.0).",
        },
        {
          name: ".gitignore",
          remediation: "Add a .gitignore file to exclude dependencies, build outputs, and .env files.",
        },
        {
          name: "design",
          remediation: "Create a design/ directory for open-design assets (SVG or .penpot).",
        },
      ];

      const checks: DoctorCheck[] = await Promise.all(
        requiredEntries.map(async ({ name, remediation }) => {
          const exists = await pathExists(resolve(targetDir, name));
          return exists
            ? {
                name,
                ok: true,
                detail: "present",
              }
            : {
                name,
                ok: false,
                detail: "missing",
                remediation,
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
          description:
            "Path to the super-oss organization folder or standalone repository (auto-detected from cwd or parent if omitted).",
        },
        strict: {
          type: "boolean",
          description:
            "When true, require at least two MCP-ready sibling repositories even in standalone checkouts.",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const explicitDir =
        typeof args.path === "string" && args.path.trim()
          ? resolve(ctx.cwd, args.path.trim())
          : null;

      let orgRoot: string;
      let standaloneRepoDir: string | null = null;

      if (explicitDir) {
        const hasOrgChildren = await hasKnownOrgRepoChildren(explicitDir);
        const explicitIsRepo = !hasOrgChildren && (await isRepositoryRoot(explicitDir));
        orgRoot = explicitDir;
        if (explicitIsRepo) {
          standaloneRepoDir = explicitDir;
        }
      } else if (await hasKnownOrgRepoChildren(ctx.cwd)) {
        orgRoot = ctx.cwd;
      } else {
        const activeRepoRoot = await resolveActiveRepoRoot(ctx.cwd);
        const parentDir = dirname(activeRepoRoot);
        const activeName = basename(activeRepoRoot);
        if (parentDir !== activeRepoRoot && (await hasSiblingOrgNodes(parentDir, activeName))) {
          orgRoot = parentDir;
        } else if (await isRepositoryRoot(activeRepoRoot)) {
          orgRoot = activeRepoRoot;
          standaloneRepoDir = activeRepoRoot;
        } else {
          orgRoot = ctx.cwd;
        }
      }

      const nodes = standaloneRepoDir
        ? [await inspectMeshNode(standaloneRepoDir, basename(standaloneRepoDir))]
        : await (async () => {
            const entries = await readdir(orgRoot, { withFileTypes: true }).catch(() => []);
            const repoDirs = entries
              .filter((e) => e.isDirectory() && !MESH_IGNORED_DIRS.has(e.name))
              .map((e) => e.name);
            return Promise.all(repoDirs.map((name) => inspectMeshNode(resolve(orgRoot, name), name)));
          })();

      const mcpNodes = nodes.filter((n) => n.mcpReady).length;
      const manifestoNodes = nodes.filter((n) => n.manifestoReady).length;
      const mode: "standalone" | "multi-node" =
        standaloneRepoDir !== null || nodes.length < 2 ? "standalone" : "multi-node";
      const strictMultiNode = Boolean(args.strict) || mode === "multi-node";
      const ok = strictMultiNode ? nodes.length > 0 && mcpNodes >= 2 : nodes.length > 0 && mcpNodes >= 1;
      const nextActions = nodes
        .filter((n) => !n.manifestoReady || !n.mcpReady)
        .map((n) =>
          `${n.name}: ${!n.mcpReady ? "add MCP/bridge entry" : ""}${!n.mcpReady && !n.manifestoReady ? " + " : ""}${!n.manifestoReady ? "add missing AGENTS.md/LICENSE/.gitignore/design" : ""}`
        );

      return {
        ok,
        summary: `Neural Mesh [${mode}]: ${nodes.length} node${nodes.length === 1 ? "" : "s"} discovered in ${orgRoot} (${mcpNodes} MCP/bridge-ready, ${manifestoNodes} Manifesto-ready)`,
        data: {
          orgRoot,
          mode,
          strict: strictMultiNode,
          nodeCount: nodes.length,
          mcpReadyCount: mcpNodes,
          manifestoReadyCount: manifestoNodes,
          nodes,
          nextActions,
        },
      };
    },
  },
  {
    name: "super_verify",
    cliCommand: "verify",
    description:
      "Run super_doctor, super_secret_scan, and super_mesh together on a target repo or forged product.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Target repository or forged product directory to verify.",
        },
        orgRoot: {
          type: "string",
          description: "Optional super-oss organization root for mesh verification.",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const targetDir = resolveTargetDir(args.path, ctx.cwd);
      const [doctor, secretScan, mesh] = await Promise.all([
        executeCoreTool("super_doctor", { path: targetDir }, ctx),
        executeCoreTool("super_secret_scan", { path: targetDir }, ctx),
        executeCoreTool("super_mesh", args.orgRoot ? { path: args.orgRoot } : {}, ctx),
      ]);

      const allPassed = doctor.ok && secretScan.ok && mesh.ok;
      return {
        ok: allPassed,
        summary: `Verify ${allPassed ? "PASSED" : "FAILED"}: ${doctor.summary} | ${secretScan.summary} | ${mesh.summary}`,
        data: {
          targetDir,
          doctor: doctor.data,
          secretScan: secretScan.data,
          mesh: mesh.data,
        },
      };
    },
  },
  {
    name: "super_forge",
    cliCommand: "forge",
    description:
      "Run the 4-stage SuperProduct Factory pipeline: (1) gh search MIT/Apache + hypergit fork, (2) repostitch assembly, (3) devstack-box containerize, (4) doctor/scan/mesh verify.",
    inputSchema: {
      type: "object",
      properties: {
        sector: {
          type: "string",
          enum: ["retail", "healthcare", "realestate", "coaching", "enterprise"],
          description: "Target sector blueprint: retail | healthcare | realestate | coaching | enterprise.",
        },
        query: {
          type: "string",
          description: "Optional GitHub search query override.",
        },
        brand: {
          type: "string",
          description: "White-label brand name for generated product configs.",
        },
        out: {
          type: "string",
          description: "Output directory for forged product assembly and container files.",
        },
        path: {
          type: "string",
          description: "Optional super-oss organization root directory.",
        },
        execute: {
          type: "boolean",
          description: "When true, execute gh search/fork and devstack-box generation; otherwise return dry-run plan.",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const allowedBase = ctx.allowedBaseDir ? resolve(ctx.allowedBaseDir) : resolve(ctx.cwd);
      const hasExplicitPath = typeof args.path === "string" && args.path.trim().length > 0;
      const hasExplicitOut = typeof args.out === "string" && args.out.trim().length > 0;

      let candidateOrg: string;
      let validatedOutDir: string | undefined;
      try {
        candidateOrg = hasExplicitPath
          ? await assertPathWithinBase(args.path as string, ctx.cwd, allowedBase, "path")
          : resolve(ctx.cwd);
        if (hasExplicitOut) {
          validatedOutDir = await assertPathWithinBase(args.out as string, ctx.cwd, allowedBase, "out");
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          summary: `Validation error: ${message}`,
          data: { error: message },
        };
      }

      const activeRepoRoot = await resolveActiveRepoRoot(ctx.cwd);
      const activeIsRepo = await isRepositoryRoot(activeRepoRoot);

      let orgRoot = candidateOrg;
      if (await pathExists(resolve(candidateOrg, "super-oss", "devstack-box"))) {
        orgRoot = resolve(candidateOrg, "super-oss");
      } else if (await pathExists(resolve(candidateOrg, "devstack-box"))) {
        orgRoot = candidateOrg;
      } else if (await hasKnownOrgRepoChildren(candidateOrg)) {
        orgRoot = candidateOrg;
      } else if (
        !hasExplicitPath &&
        dirname(candidateOrg) !== candidateOrg &&
        (await hasSiblingOrgNodes(dirname(candidateOrg), basename(candidateOrg)))
      ) {
        orgRoot = dirname(candidateOrg);
      } else if (!hasExplicitPath && activeIsRepo) {
        orgRoot = activeRepoRoot;
      }

      const requestedExecute = Boolean(args.execute);

      let forgeReport: Awaited<ReturnType<typeof runForgePipeline>>;
      try {
        forgeReport = await runForgePipeline(
          {
            sector: typeof args.sector === "string" ? args.sector : undefined,
            query: typeof args.query === "string" ? args.query : undefined,
            brand: typeof args.brand === "string" ? args.brand : undefined,
            outDir: validatedOutDir,
            orgRoot,
            execute: requestedExecute,
          },
          ctx.commandRunner,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          summary: `Forge [failed] (${typeof args.sector === "string" ? args.sector : "retail"}) -> ${message}`,
          data: {
            mode: requestedExecute ? "executed" : "dry-run",
            sector: typeof args.sector === "string" ? args.sector : "retail",
            error: message,
          },
        };
      }

      const defaultVerifyTarget = activeIsRepo
        ? activeRepoRoot
        : (await pathExists(resolve(orgRoot, "super-cli")))
          ? resolve(orgRoot, "super-cli")
          : ctx.cwd;

      const verifyTarget =
        forgeReport.stages.containerize.executed && forgeReport.stages.containerize.outputDir
          ? forgeReport.stages.containerize.outputDir
          : defaultVerifyTarget;

      const verify = await executeCoreTool(
        "super_verify",
        { path: verifyTarget, orgRoot },
        ctx,
      );

      const discoverOk = forgeReport.stages.discoverAndFork.forkTargets.every(
        (target) =>
          !target.status.startsWith("skipped:") && !target.status.startsWith("failed"),
      );
      const containerizeOk =
        !requestedExecute ||
        !validatedOutDir ||
        (forgeReport.stages.containerize.executed &&
          Boolean(forgeReport.stages.stitchAssembly.writtenManifest));
      const overallOk = discoverOk && containerizeOk && verify.ok;

      return {
        ok: overallOk,
        summary: `Forge [${forgeReport.mode}] (${forgeReport.sector.id}) -> ${verify.summary}`,
        data: {
          ...forgeReport,
          verification: verify.data,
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
