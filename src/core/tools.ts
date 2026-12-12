import { access, lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { runForgePipeline } from "./forge.ts";
import { probeMeshNode, runMeshWorkflow } from "../mcp/orchestrator.ts";
import type {
  CoreToolDefinition,
  DoctorCheck,
  DoctorReport,
  MeshNodeReport,
  MeshOrchestrationStep,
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
    mcpEntry: ["dist-cli/mcp/server.js", "mcp/server.ts"],
  },
  repostitch: {
    role: "Creation & UI Cortex (Multi-Repo Canvas, WebContainers & Possibility Engine)",
    powers: ["devstack-box", "hypergit"],
    mcpEntry: ["bin/repostitch-mcp.mjs"],
  },
  "devstack-box": {
    role: "Deployment & Container Hands (Idea Planner, Business Packs & Docker Studio)",
    powers: ["repostitch", "super-cli"],
    mcpEntry: ["src/mcp.js"],
  },
  ".github": {
    role: "Org Constitution (Manifesto, Shared Identity & Open-Design Standards)",
    powers: ["super-cli", "hypergit", "repostitch", "devstack-box"],
    mcpEntry: [],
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

export class PathContainmentError extends Error {
  readonly code = "PATH_CONTAINMENT_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "PathContainmentError";
  }
}

function isPathContained(canonicalRoot: string, canonicalTarget: string): boolean {
  const rel = relative(canonicalRoot, canonicalTarget);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return false;
  }
  return true;
}

async function resolveCanonicalPath(targetPath: string, rawLabel: string): Promise<string> {
  const absoluteTarget = resolve(targetPath);
  const missingSegments: string[] = [];
  let current = absoluteTarget;

  while (true) {
    try {
      const canonicalExisting = await realpath(current);
      return missingSegments.length === 0
        ? canonicalExisting
        : resolve(canonicalExisting, ...missingSegments.reverse());
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") {
        throw err;
      }

      try {
        const stats = await lstat(current);
        if (stats.isSymbolicLink()) {
          throw new PathContainmentError(
            `Path "${rawLabel}" traverses a dangling symlink and cannot be verified for workspace containment.`,
          );
        }
      } catch (lstatErr) {
        if (lstatErr instanceof PathContainmentError) {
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
 * Resolves a caller-supplied path and verifies that its canonical realpath
 * remains strictly contained within the canonical workspace root (`allowedBaseDir ?? rootCwd`).
 */
export async function resolveContainedPath(
  rawPath: unknown,
  rootCwd: string,
  paramName = "path",
  allowedBaseDir?: string,
): Promise<string> {
  const resolvedCwd = resolve(rootCwd);
  const resolvedBase = resolve(allowedBaseDir ?? rootCwd);
  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(resolvedBase);
  } catch {
    throw new PathContainmentError(
      `Workspace root does not exist or is inaccessible: ${allowedBaseDir ?? rootCwd}`,
    );
  }

  if (rawPath === undefined || rawPath === null) {
    const canonicalCwd = await resolveCanonicalPath(resolvedCwd, rootCwd);
    if (!isPathContained(canonicalRoot, canonicalCwd)) {
      throw new PathContainmentError(
        `Path containment violation for "${paramName}": "${rootCwd}" resolves outside the configured workspace root.`,
      );
    }
    return canonicalCwd;
  }

  if (typeof rawPath !== "string") {
    throw new PathContainmentError(
      `Invalid "${paramName}": expected a string path within the workspace root.`,
    );
  }

  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    const canonicalCwd = await resolveCanonicalPath(resolvedCwd, rootCwd);
    if (!isPathContained(canonicalRoot, canonicalCwd)) {
      throw new PathContainmentError(
        `Path containment violation for "${paramName}": "${rootCwd}" resolves outside the configured workspace root.`,
      );
    }
    return canonicalCwd;
  }

  if (trimmed.includes("\u0000")) {
    throw new PathContainmentError(`Invalid "${paramName}": null bytes are not allowed.`);
  }

  const candidate = resolve(resolvedCwd, trimmed);
  const canonicalTarget = await resolveCanonicalPath(candidate, trimmed);

  if (!isPathContained(canonicalRoot, canonicalTarget)) {
    throw new PathContainmentError(
      `Path containment violation for "${paramName}": "${trimmed}" resolves outside the configured workspace root.`,
    );
  }

  return canonicalTarget;
}

function hasProvidedPathArg(value: unknown): boolean {
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  return value !== undefined && value !== null;
}

async function findMcpEntryPath(dir: string, name: string): Promise<string | null> {
  const entries = ROLE_MAP[name]?.mcpEntry ?? [...DEFAULT_MCP_ENTRIES];
  for (const relPath of entries) {
    if (await pathExists(resolve(dir, relPath))) {
      return relPath;
    }
  }
  return null;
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

async function inspectMeshNode(
  dir: string,
  name: string,
  options: { probe?: boolean; probeTimeoutMs?: number; signal?: AbortSignal } = {},
): Promise<MeshNodeReport> {
  const meta = ROLE_MAP[name] ?? {
    role: "Ecosystem Module",
    powers: [],
    mcpEntry: [...DEFAULT_MCP_ENTRIES],
  };
  const [hasAgents, hasLicense, hasGitignore, hasDesign, mcpEntryPath] = await Promise.all([
    pathExists(resolve(dir, "AGENTS.md")),
    pathExists(resolve(dir, "LICENSE")),
    pathExists(resolve(dir, ".gitignore")),
    pathExists(resolve(dir, "design")),
    findMcpEntryPath(dir, name),
  ]);

  const mcpEntryPresent = mcpEntryPath !== null;
  let mcpProbe = undefined;
  let mcpReady = mcpEntryPresent;

  if (options.probe) {
    if (!mcpEntryPresent) {
      mcpProbe = {
        attempted: false,
        ok: false,
        error: "No MCP server entrypoint found",
      };
      mcpReady = false;
    } else {
      mcpProbe = await probeMeshNode(name, dir, {
        timeoutMs: options.probeTimeoutMs,
        signal: options.signal,
      });
      mcpReady = mcpProbe.ok;
    }
  }

  return {
    name,
    path: dir,
    role: meta.role,
    powers: meta.powers,
    mcpReady,
    mcpEntryPresent,
    mcpEntryPath,
    ...(mcpProbe ? { mcpProbe } : {}),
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
      const targetDir = await resolveContainedPath(args.path, ctx.cwd, "path", ctx.allowedBaseDir);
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
      const targetDir = await resolveContainedPath(args.path, ctx.cwd, "path", ctx.allowedBaseDir);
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
        probe: {
          type: "boolean",
          description:
            "When true, spawn each sibling MCP server over stdio and verify a live 2025-03-26 handshake (initialize, ping, tools/list).",
        },
        probeTimeoutMs: {
          type: "number",
          description: "Optional per-node live MCP probe timeout in milliseconds (default: 5000).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const canonicalCwd = await resolveContainedPath(undefined, ctx.cwd, "path", ctx.allowedBaseDir);
      const explicitDir = hasProvidedPathArg(args.path)
        ? await resolveContainedPath(args.path, ctx.cwd, "path", ctx.allowedBaseDir)
        : null;
      const shouldProbe = Boolean(args.probe);
      const probeTimeoutMs =
        typeof args.probeTimeoutMs === "number" && Number.isFinite(args.probeTimeoutMs) && args.probeTimeoutMs > 0
          ? args.probeTimeoutMs
          : undefined;

      let orgRoot: string;
      let standaloneRepoDir: string | null = null;

      if (explicitDir) {
        const hasOrgChildren = await hasKnownOrgRepoChildren(explicitDir);
        const explicitIsRepo = !hasOrgChildren && (await isRepositoryRoot(explicitDir));
        orgRoot = explicitDir;
        if (explicitIsRepo) {
          standaloneRepoDir = explicitDir;
        }
      } else if (await hasKnownOrgRepoChildren(canonicalCwd)) {
        orgRoot = canonicalCwd;
      } else if (ctx.allowParentOrgDiscovery) {
        const activeRepoRoot = await resolveActiveRepoRoot(canonicalCwd);
        const parentDir = dirname(activeRepoRoot);
        const activeName = basename(activeRepoRoot);
        if (parentDir !== activeRepoRoot && (await hasSiblingOrgNodes(parentDir, activeName))) {
          orgRoot = parentDir;
        } else if (await isRepositoryRoot(activeRepoRoot)) {
          orgRoot = activeRepoRoot;
          standaloneRepoDir = activeRepoRoot;
        } else {
          orgRoot = canonicalCwd;
        }
      } else if (await isRepositoryRoot(canonicalCwd)) {
        orgRoot = canonicalCwd;
        standaloneRepoDir = canonicalCwd;
      } else {
        orgRoot = canonicalCwd;
      }

      const inspectOpts = { probe: shouldProbe, probeTimeoutMs, signal: ctx.signal };
      const nodes = standaloneRepoDir
        ? [await inspectMeshNode(standaloneRepoDir, basename(standaloneRepoDir), inspectOpts)]
        : await (async () => {
            const entries = await readdir(orgRoot, { withFileTypes: true }).catch(() => []);
            const repoDirs = entries
              .filter((e) => e.isDirectory() && !MESH_IGNORED_DIRS.has(e.name))
              .map((e) => e.name);
            return Promise.all(repoDirs.map((name) => inspectMeshNode(resolve(orgRoot, name), name, inspectOpts)));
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
        summary: `Neural Mesh [${mode}${shouldProbe ? ":probed" : ""}]: ${nodes.length} node${nodes.length === 1 ? "" : "s"} discovered in ${orgRoot} (${mcpNodes} MCP/bridge-ready, ${manifestoNodes} Manifesto-ready)`,
        data: {
          orgRoot,
          mode,
          strict: strictMultiNode,
          probed: shouldProbe,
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
    name: "super_mesh_run",
    cliCommand: "mesh-run",
    description:
      "Execute a bounded multi-repo MCP workflow across sibling nodes with hop/depth/timeout budgets, cycle detection, cancellation propagation, and structured tracing.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Organization workspace root containing sibling repositories (defaults to cwd or parent).",
        },
        steps: {
          type: "array",
          description: "Ordered list of workflow steps: [{ node, tool, arguments }].",
        },
        maxHops: {
          type: "number",
          description: "Maximum allowed tool hops (default: 12; must be positive integer).",
        },
        maxDepth: {
          type: "number",
          description: "Maximum allowed recursion depth (default: 4; must be positive integer).",
        },
        timeoutMs: {
          type: "number",
          description: "Wall-clock workflow timeout in milliseconds (default: 30000; must be positive).",
        },
        traceId: {
          type: "string",
          description: "Optional correlation trace ID to propagate across hops.",
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const rawSteps = args.steps;
      if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
        return {
          ok: false,
          summary: "Mesh run failed: steps must be a non-empty array of { node, tool, arguments }",
          data: { budgetCode: "INVALID_BUDGET", error: "steps must be a non-empty array" },
        };
      }

      const steps: MeshOrchestrationStep[] = [];
      for (const rawStep of rawSteps) {
        if (typeof rawStep !== "object" || rawStep === null || Array.isArray(rawStep)) {
          return {
            ok: false,
            summary: "Mesh run failed: each step must be an object with node and tool",
            data: { budgetCode: "INVALID_BUDGET", error: "invalid step entry" },
          };
        }
        const entry = rawStep as Record<string, unknown>;
        if (typeof entry.node !== "string" || typeof entry.tool !== "string") {
          return {
            ok: false,
            summary: "Mesh run failed: each step requires string node and tool fields",
            data: { budgetCode: "INVALID_BUDGET", error: "step missing node or tool" },
          };
        }
        steps.push({
          node: entry.node,
          tool: entry.tool,
          arguments:
            typeof entry.arguments === "object" && entry.arguments !== null && !Array.isArray(entry.arguments)
              ? (entry.arguments as Record<string, unknown>)
              : {},
        });
      }

      const canonicalCwd = await resolveContainedPath(undefined, ctx.cwd, "path", ctx.allowedBaseDir);
      let explicitRoot: string;
      if (hasProvidedPathArg(args.path)) {
        explicitRoot = await resolveContainedPath(args.path, ctx.cwd, "path", ctx.allowedBaseDir);
      } else if (await hasKnownOrgRepoChildren(canonicalCwd)) {
        explicitRoot = canonicalCwd;
      } else if (ctx.allowParentOrgDiscovery) {
        const activeRepoRoot = await resolveActiveRepoRoot(canonicalCwd);
        const parentDir = dirname(activeRepoRoot);
        explicitRoot = parentDir !== activeRepoRoot ? parentDir : activeRepoRoot;
      } else {
        explicitRoot = canonicalCwd;
      }

      const result = await runMeshWorkflow(
        {
          orgRoot: explicitRoot,
          steps,
          budgets: {
            maxHops: args.maxHops !== undefined ? (args.maxHops as number) : ctx.mesh?.maxHops,
            maxDepth: args.maxDepth !== undefined ? (args.maxDepth as number) : ctx.mesh?.maxDepth,
            timeoutMs: args.timeoutMs !== undefined ? (args.timeoutMs as number) : undefined,
          },
          traceId: typeof args.traceId === "string" ? args.traceId : ctx.mesh?.traceId,
          parentSpanId: ctx.mesh?.parentSpanId,
          initialDepth: ctx.mesh ? ctx.mesh.depth + 1 : 1,
          initialHopCount: ctx.mesh?.hopCount ?? 0,
          initialVisitedEdges: ctx.mesh?.visitedEdges ?? [],
        },
        {
          signal: ctx.signal,
          emitProgress: ctx.emitProgress,
          emitLog: ctx.emitLog,
        },
      );

      return {
        ok: result.ok,
        summary: result.ok
          ? `Mesh run [${result.traceId}]: completed ${result.trace.length} hop(s)`
          : `Mesh run [${result.traceId}] failed (${result.budgetCode ?? "ERROR"}): ${result.error ?? "unknown error"}`,
        data: result,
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
      const targetDir = await resolveContainedPath(args.path, ctx.cwd, "path", ctx.allowedBaseDir);
      const orgRootDir = hasProvidedPathArg(args.orgRoot)
        ? await resolveContainedPath(args.orgRoot, ctx.cwd, "orgRoot", ctx.allowedBaseDir)
        : undefined;
      const [doctor, secretScan, mesh] = await Promise.all([
        executeCoreTool("super_doctor", { path: targetDir }, ctx),
        executeCoreTool("super_secret_scan", { path: targetDir }, ctx),
        executeCoreTool("super_mesh", orgRootDir ? { path: orgRootDir } : {}, ctx),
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
      const canonicalCwd = await resolveContainedPath(undefined, ctx.cwd, "path", ctx.allowedBaseDir);
      const canonicalBase = ctx.allowedBaseDir
        ? await resolveContainedPath(undefined, ctx.allowedBaseDir, "path", ctx.allowedBaseDir)
        : canonicalCwd;
      const hasExplicitPath = hasProvidedPathArg(args.path);
      const candidateOrg = await resolveContainedPath(args.path, ctx.cwd, "path", ctx.allowedBaseDir);
      const outDir = hasProvidedPathArg(args.out)
        ? await resolveContainedPath(args.out, ctx.cwd, "out", ctx.allowedBaseDir)
        : undefined;

      const activeRepoRoot = ctx.allowParentOrgDiscovery
        ? await resolveActiveRepoRoot(canonicalCwd)
        : canonicalCwd;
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
        ctx.allowParentOrgDiscovery &&
        dirname(candidateOrg) !== candidateOrg &&
        (await hasSiblingOrgNodes(dirname(candidateOrg), basename(candidateOrg)))
      ) {
        orgRoot = dirname(candidateOrg);
      } else if (!hasExplicitPath && activeIsRepo && isPathContained(canonicalBase, activeRepoRoot)) {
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
            outDir,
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

      const defaultVerifyTarget =
        activeIsRepo && isPathContained(canonicalBase, activeRepoRoot)
          ? activeRepoRoot
          : (await pathExists(resolve(orgRoot, "super-cli"))) &&
              isPathContained(canonicalBase, resolve(orgRoot, "super-cli"))
            ? resolve(orgRoot, "super-cli")
            : canonicalCwd;

      const verifyTarget =
        forgeReport.stages.containerize.executed && forgeReport.stages.containerize.outputDir
          ? forgeReport.stages.containerize.outputDir
          : defaultVerifyTarget;

      const verifyArgs: Record<string, unknown> = { path: verifyTarget };
      if (isPathContained(canonicalBase, orgRoot)) {
        verifyArgs.orgRoot = orgRoot;
      }

      const verify = await executeCoreTool("super_verify", verifyArgs, ctx);

      const discoverOk = forgeReport.stages.discoverAndFork.forkTargets.every(
        (target) =>
          !target.status.startsWith("skipped:") && !target.status.startsWith("failed"),
      );
      const containerizeOk =
        !requestedExecute ||
        !outDir ||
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
