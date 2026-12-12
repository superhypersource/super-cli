import { access, chmod, constants, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { runForgePipeline } from "./forge.ts";
import { assertPathWithinBase } from "./paths.ts";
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

const PRE_PUSH_HOOK_MARKER = "# Managed by super-cli pre-push hook";

const PRE_PUSH_HOOK_SCRIPT = `#!/usr/bin/env sh
${PRE_PUSH_HOOK_MARKER}
set -e

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"

if command -v super >/dev/null 2>&1; then
  exec super scan --path "$REPO_ROOT"
elif [ -n "\${SUPER_CLI_BIN:-}" ] && [ -f "$SUPER_CLI_BIN" ]; then
  exec node "$SUPER_CLI_BIN" scan --path "$REPO_ROOT"
elif command -v hypergit >/dev/null 2>&1; then
  exec hypergit secret-check --repo "$REPO_ROOT"
else
  echo "super-cli pre-push hook: neither 'super' nor 'hypergit' was found in PATH." >&2
  exit 1
fi
`;

async function isExecutableFile(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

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
    description:
      "Check Super & Hyper Open-Source repo readiness (AGENTS.md, LICENSE, design/LICENSE, .gitignore, pre-push hook).",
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
        {
          name: "design/LICENSE",
          remediation: "Add a design/LICENSE file declaring CC-BY-SA-4.0 for open-design assets.",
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

      const hookPath = resolve(targetDir, ".git", "hooks", "pre-push");
      const hookExists = await pathExists(hookPath);
      const hookExecutable = hookExists ? await isExecutableFile(hookPath) : false;
      checks.push({
        name: ".git/hooks/pre-push",
        ok: hookExists && hookExecutable,
        detail: hookExists
          ? hookExecutable
            ? "installed"
            : "present but not executable (run `super hooks install`)"
          : "missing (run `super hooks install`)",
        advisory: true,
      });

      const requiredChecks = checks.filter((check) => !check.advisory);
      const healthy = requiredChecks.every((check) => check.ok);
      const report: DoctorReport = {
        targetDir,
        backend: ctx.backend.id,
        checks,
        healthy,
      };

      const passedCount = requiredChecks.filter((c) => c.ok).length;
      return {
        ok: healthy,
        summary: `Doctor: ${passedCount}/${requiredChecks.length} Manifesto checks passed in ${targetDir}`,
        data: report,
      };
    },
  },
  {
    name: "super_hooks",
    cliCommand: "hooks",
    description:
      "Install or inspect a git pre-push secret-scanning hook running super scan (fallback: hypergit secret-check).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "Hook action to run: install | status (defaults to install).",
        },
        path: {
          type: "string",
          description: "Target git repository directory (defaults to current working directory).",
        },
        force: {
          type: "boolean",
          description: "Overwrite an existing custom pre-push hook when true.",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const targetDir = resolveTargetDir(args.path, ctx.cwd);
      const action =
        typeof args.action === "string" && args.action.trim().length > 0
          ? args.action.trim().toLowerCase()
          : "install";
      const force = Boolean(args.force);

      if (action !== "install" && action !== "status") {
        return {
          ok: false,
          summary: `Unsupported hooks action "${action}". Expected "install" or "status".`,
          data: { targetDir, action, installed: false },
        };
      }

      const gitDir = resolve(targetDir, ".git");
      if (!(await pathExists(gitDir))) {
        return {
          ok: false,
          summary: `No .git directory found in ${targetDir}. Initialize a git repository before managing hooks.`,
          data: { targetDir, action, installed: false },
        };
      }

      const hooksDir = resolve(gitDir, "hooks");
      const hookPath = resolve(hooksDir, "pre-push");
      const exists = await pathExists(hookPath);
      const existingContent = exists ? await readFile(hookPath, "utf8").catch(() => "") : "";
      const managed = exists && existingContent.includes(PRE_PUSH_HOOK_MARKER);
      const executable = exists ? await isExecutableFile(hookPath) : false;

      if (action === "status") {
        const installed = exists && executable;
        return {
          ok: installed,
          summary: installed
            ? `Pre-push hook installed at ${hookPath} (${managed ? "managed by super-cli" : "custom hook"})`
            : `Pre-push hook not installed at ${hookPath}`,
          data: { targetDir, hookPath, installed, executable, managed },
        };
      }

      if (exists && !managed && !force) {
        return {
          ok: false,
          summary: `Refusing to overwrite existing custom pre-push hook at ${hookPath}. Re-run with --force to replace it.`,
          data: {
            targetDir,
            hookPath,
            installed: false,
            overwritten: false,
            customHookPresent: true,
          },
        };
      }

      await mkdir(hooksDir, { recursive: true });
      await writeFile(hookPath, PRE_PUSH_HOOK_SCRIPT, { encoding: "utf8", mode: 0o755 });
      if (process.platform !== "win32") {
        await chmod(hookPath, 0o755);
      }

      return {
        ok: true,
        summary: `Installed executable pre-push secret-scan hook at ${hookPath}`,
        data: {
          targetDir,
          hookPath,
          installed: true,
          executable: true,
          managed: true,
          overwritten: exists,
        },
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
      const explicitDir =
        typeof args.path === "string" && args.path.trim()
          ? resolve(ctx.cwd, args.path.trim())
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

      const explicitRoot =
        typeof args.path === "string" && args.path.trim()
          ? resolve(ctx.cwd, args.path.trim())
          : (await hasKnownOrgRepoChildren(ctx.cwd))
            ? ctx.cwd
            : dirname(await resolveActiveRepoRoot(ctx.cwd));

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
