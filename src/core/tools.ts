import { access, readdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { defaultApprovalStore, normalizeAllowlist } from "./approval.ts";
import {
  computeVerifyMetric,
  findSectorBlueprint,
  resolveSanitizedBrand,
  runAssembleLoop,
  runContainerizeLoop,
  runDiscoverLoop,
  runForgePipeline,
} from "./forge.ts";
import { assertPathWithinBase, resolveRealPath } from "./paths.ts";
import { probeMeshNode, runMeshWorkflow } from "../mcp/orchestrator.ts";
import type {
  ApprovalPlanBinding,
  CoreToolDefinition,
  DoctorCheck,
  DoctorReport,
  MeshNodeReport,
  MeshOrchestrationStep,
  MeshReport,
  SecretScanReport,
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
      "Run super_doctor, super_secret_scan, and super_mesh together on a target repo or forged product with a numeric verification metric.",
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
      return runVerifyLoopTool(args, ctx);
    },
  },
  {
    name: "super_forge_discover",
    cliCommand: "forge-discover",
    mutating: true,
    description:
      "Loop 1 (Discovery): Search permissive GitHub repos and fork allowlisted targets with two-phase approval and numeric evaluation metric.",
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
        path: {
          type: "string",
          description: "Optional super-oss organization root directory.",
        },
        allowlist: {
          type: "array",
          items: { type: "string" },
          description: "Explicit list of allowed 'owner/repo' repositories authorized for gh repo fork.",
        },
        execute: {
          type: "boolean",
          description: "When true, run live gh search and fork allowlisted repos (requires valid approvalToken).",
        },
        approvalToken: {
          type: "string",
          description: "Single-use approval token issued by Phase 1 dry-run (expires within 10 minutes).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const prepared = await prepareForgeArgs("super_forge_discover", args, ctx);
      if (!prepared.ok) {
        return prepared.result;
      }
      const { orgRoot, realOrgRoot, allowedBase, blueprint, brandName, allowlist, requestedExecute, binding } =
        prepared.value;
      const store = ctx.approvalStore ?? defaultApprovalStore;

      if (requestedExecute) {
        const consumed = store.consume(
          typeof args.approvalToken === "string" ? args.approvalToken : undefined,
          binding,
        );
        if (!consumed.ok) {
          return {
            ok: false,
            summary: `Approval error (${consumed.code}): ${consumed.error}`,
            data: {
              loop: "discover",
              mode: "blocked",
              errorCode: consumed.code,
              error: consumed.error,
              metric: {
                name: "allowlisted_fork_rate",
                value: 0,
                unit: "percent",
                passed: false,
                threshold: 100,
                detail: consumed.error,
              },
            },
          };
        }
        if (allowlist.length === 0) {
          const message =
            "Repository allowlist is required before running gh repo fork. Pass allowlist: ['owner/repo'].";
          return {
            ok: false,
            summary: `Allowlist error: ${message}`,
            data: {
              loop: "discover",
              mode: "blocked",
              errorCode: "ALLOWLIST_REQUIRED",
              error: message,
              metric: {
                name: "allowlisted_fork_rate",
                value: 0,
                unit: "percent",
                passed: false,
                threshold: 100,
                detail: message,
              },
            },
          };
        }
      }

      try {
        const report = await runDiscoverLoop(
          {
            sector: blueprint.id,
            query: typeof args.query === "string" ? args.query : undefined,
            brand: brandName,
            orgRoot,
            workspaceRoot: allowedBase,
            allowlist,
            execute: requestedExecute,
          },
          ctx.commandRunner,
        );

        const approval = requestedExecute
          ? undefined
          : store.issue({ ...binding, orgRoot: realOrgRoot });

        return {
          ok: report.ok,
          summary: `Forge Discover [${report.mode}] (${blueprint.id}) — ${report.metric.name}: ${report.metric.value}${report.metric.unit === "percent" ? "%" : ""}`,
          data: {
            ...report,
            ...(approval ? { approval } : {}),
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          summary: `Forge Discover [failed] (${blueprint.id}) -> ${message}`,
          data: {
            loop: "discover",
            mode: requestedExecute ? "executed" : "dry-run",
            error: message,
            metric: {
              name: "allowlisted_fork_rate",
              value: 0,
              unit: "percent",
              passed: false,
              threshold: 100,
              detail: message,
            },
          },
        };
      }
    },
  },
  {
    name: "super_forge_assemble",
    cliCommand: "forge-assemble",
    mutating: true,
    description:
      "Loop 2 (Assembly): Check repostitch CLI availability or run real repostitch assembly with two-phase approval and numeric metric.",
    inputSchema: {
      type: "object",
      properties: {
        sector: {
          type: "string",
          enum: ["retail", "healthcare", "realestate", "coaching", "enterprise"],
          description: "Target sector blueprint: retail | healthcare | realestate | coaching | enterprise.",
        },
        brand: {
          type: "string",
          description: "White-label brand name for generated product configs.",
        },
        out: {
          type: "string",
          description: "Contained output directory for assembled product files.",
        },
        path: {
          type: "string",
          description: "Optional super-oss organization root directory.",
        },
        execute: {
          type: "boolean",
          description: "When true, invoke repostitch CLI into outDir (requires valid approvalToken).",
        },
        approvalToken: {
          type: "string",
          description: "Single-use approval token issued by Phase 1 dry-run (expires within 10 minutes).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const prepared = await prepareForgeArgs("super_forge_assemble", args, ctx);
      if (!prepared.ok) {
        return prepared.result;
      }
      const { orgRoot, realOrgRoot, allowedBase, validatedOutDir, blueprint, brandName, requestedExecute, binding } =
        prepared.value;
      const store = ctx.approvalStore ?? defaultApprovalStore;

      if (requestedExecute) {
        const consumed = store.consume(
          typeof args.approvalToken === "string" ? args.approvalToken : undefined,
          binding,
        );
        if (!consumed.ok) {
          return {
            ok: false,
            summary: `Approval error (${consumed.code}): ${consumed.error}`,
            data: {
              loop: "assemble",
              mode: "blocked",
              errorCode: consumed.code,
              error: consumed.error,
              metric: {
                name: "assembly_readiness_score",
                value: 0,
                unit: "percent",
                passed: false,
                threshold: 100,
                detail: consumed.error,
              },
            },
          };
        }
      }

      try {
        const report = await runAssembleLoop(
          {
            sector: blueprint.id,
            brand: brandName,
            outDir: validatedOutDir,
            orgRoot,
            workspaceRoot: allowedBase,
            execute: requestedExecute,
          },
          ctx.commandRunner,
        );

        const approval = requestedExecute
          ? undefined
          : store.issue({ ...binding, orgRoot: realOrgRoot });

        return {
          ok: report.ok,
          summary: `Forge Assemble [${report.mode}] (${blueprint.id}) — ${report.metric.name}: ${report.metric.value}%`,
          data: {
            ...report,
            ...(approval ? { approval } : {}),
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          summary: `Forge Assemble [failed] (${blueprint.id}) -> ${message}`,
          data: {
            loop: "assemble",
            mode: requestedExecute ? "executed" : "dry-run",
            error: message,
            metric: {
              name: "assembly_readiness_score",
              value: 0,
              unit: "percent",
              passed: false,
              threshold: 100,
              detail: message,
            },
          },
        };
      }
    },
  },
  {
    name: "super_forge_containerize",
    cliCommand: "forge-containerize",
    mutating: true,
    description:
      "Loop 3 (Containerization): Generate devstack-box container pack into a contained outDir with two-phase approval and numeric metric.",
    inputSchema: {
      type: "object",
      properties: {
        sector: {
          type: "string",
          enum: ["retail", "healthcare", "realestate", "coaching", "enterprise"],
          description: "Target sector blueprint: retail | healthcare | realestate | coaching | enterprise.",
        },
        brand: {
          type: "string",
          description: "White-label brand name for generated container configs.",
        },
        out: {
          type: "string",
          description: "Contained output directory for generated container files.",
        },
        path: {
          type: "string",
          description: "Optional super-oss organization root directory.",
        },
        execute: {
          type: "boolean",
          description: "When true, run devstack-box generation into outDir (requires valid approvalToken).",
        },
        approvalToken: {
          type: "string",
          description: "Single-use approval token issued by Phase 1 dry-run (expires within 10 minutes).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const prepared = await prepareForgeArgs("super_forge_containerize", args, ctx);
      if (!prepared.ok) {
        return prepared.result;
      }
      const { orgRoot, realOrgRoot, allowedBase, validatedOutDir, blueprint, brandName, requestedExecute, binding } =
        prepared.value;
      const store = ctx.approvalStore ?? defaultApprovalStore;

      if (requestedExecute) {
        const consumed = store.consume(
          typeof args.approvalToken === "string" ? args.approvalToken : undefined,
          binding,
        );
        if (!consumed.ok) {
          return {
            ok: false,
            summary: `Approval error (${consumed.code}): ${consumed.error}`,
            data: {
              loop: "containerize",
              mode: "blocked",
              errorCode: consumed.code,
              error: consumed.error,
              metric: {
                name: "container_readiness_score",
                value: 0,
                unit: "percent",
                passed: false,
                threshold: 100,
                detail: consumed.error,
              },
            },
          };
        }
      }

      try {
        const report = await runContainerizeLoop(
          {
            sector: blueprint.id,
            brand: brandName,
            outDir: validatedOutDir,
            orgRoot,
            workspaceRoot: allowedBase,
            execute: requestedExecute,
          },
          ctx.commandRunner,
        );

        const approval = requestedExecute
          ? undefined
          : store.issue({ ...binding, orgRoot: realOrgRoot });

        return {
          ok: report.ok,
          summary: `Forge Containerize [${report.mode}] (${blueprint.id}) — ${report.metric.name}: ${report.metric.value}%`,
          data: {
            ...report,
            ...(approval ? { approval } : {}),
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          summary: `Forge Containerize [failed] (${blueprint.id}) -> ${message}`,
          data: {
            loop: "containerize",
            mode: requestedExecute ? "executed" : "dry-run",
            error: message,
            metric: {
              name: "container_readiness_score",
              value: 0,
              unit: "percent",
              passed: false,
              threshold: 100,
              detail: message,
            },
          },
        };
      }
    },
  },
  {
    name: "super_forge_verify",
    cliCommand: "forge-verify",
    mutating: false,
    description:
      "Loop 4 (Verification): Run Manifesto doctor, secret scan, and Neural Mesh verification with a numeric evaluation metric.",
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
      return runVerifyLoopTool(args, ctx);
    },
  },
  {
    name: "super_forge",
    cliCommand: "forge",
    mutating: true,
    description:
      "Orchestrate the 4 guarded SuperProduct loops (discover, assemble, containerize, verify) with per-loop numeric metrics and two-phase approval tokens.",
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
          description: "Contained output directory for forged product assembly and container files.",
        },
        path: {
          type: "string",
          description: "Optional super-oss organization root directory.",
        },
        allowlist: {
          type: "array",
          items: { type: "string" },
          description: "Explicit list of allowed 'owner/repo' repositories authorized for gh repo fork.",
        },
        execute: {
          type: "boolean",
          description:
            "When true, execute mutations using a single-use approvalToken from Phase 1 dry-run; otherwise return dry-run plan and approval token.",
        },
        approvalToken: {
          type: "string",
          description: "Single-use approval token issued by Phase 1 dry-run (expires within 10 minutes).",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const prepared = await prepareForgeArgs("super_forge", args, ctx);
      if (!prepared.ok) {
        return prepared.result;
      }
      const {
        orgRoot,
        realOrgRoot,
        allowedBase,
        activeRepoRoot,
        activeIsRepo,
        validatedOutDir,
        blueprint,
        brandName,
        allowlist,
        requestedExecute,
        binding,
      } = prepared.value;

      const store = ctx.approvalStore ?? defaultApprovalStore;

      if (requestedExecute) {
        const consumed = store.consume(
          typeof args.approvalToken === "string" ? args.approvalToken : undefined,
          binding,
        );
        if (!consumed.ok) {
          return {
            ok: false,
            summary: `Approval error (${consumed.code}): ${consumed.error}`,
            data: {
              mode: "blocked",
              sector: blueprint.id,
              errorCode: consumed.code,
              error: consumed.error,
            },
          };
        }
      }

      let forgeReport: Awaited<ReturnType<typeof runForgePipeline>>;
      try {
        forgeReport = await runForgePipeline(
          {
            sector: blueprint.id,
            query: typeof args.query === "string" ? args.query : undefined,
            brand: brandName,
            outDir: validatedOutDir,
            orgRoot,
            workspaceRoot: allowedBase,
            allowlist,
            execute: requestedExecute,
          },
          ctx.commandRunner,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          summary: `Forge [failed] (${blueprint.id}) -> ${message}`,
          data: {
            mode: requestedExecute ? "executed" : "dry-run",
            sector: blueprint.id,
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
        "super_forge_verify",
        { path: verifyTarget, orgRoot },
        ctx,
      );
      const verifyData = verify.data as {
        loop?: "verify";
        ok?: boolean;
        targetDir: string;
        doctor: DoctorReport;
        secretScan: SecretScanReport;
        mesh: MeshReport;
        metric: { name: string; value: number; unit: string; passed: boolean; threshold?: number; detail?: string };
      };

      const discoverOk = forgeReport.loops.discover.ok;
      const containerizeOk = forgeReport.loops.containerize.ok;
      const overallOk = discoverOk && containerizeOk && verify.ok;

      const approval = requestedExecute
        ? undefined
        : store.issue({ ...binding, orgRoot: realOrgRoot });

      return {
        ok: overallOk,
        summary: `Forge [${forgeReport.mode}] (${forgeReport.sector.id}) -> ${verify.summary}`,
        data: {
          ...forgeReport,
          loops: {
            discover: forgeReport.loops.discover,
            assemble: forgeReport.loops.assemble,
            containerize: forgeReport.loops.containerize,
            verify: verifyData,
          },
          metrics: {
            discover: forgeReport.loops.discover.metric,
            assemble: forgeReport.loops.assemble.metric,
            containerize: forgeReport.loops.containerize.metric,
            verify: verifyData.metric,
          },
          verification: verify.data,
          ...(approval ? { approval } : {}),
        },
      };
    },
  },
];

async function runVerifyLoopTool(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolExecutionResult> {
  const targetDir = resolveTargetDir(args.path, ctx.cwd);
  const [doctor, secretScan, mesh] = await Promise.all([
    executeCoreTool("super_doctor", { path: targetDir }, ctx),
    executeCoreTool("super_secret_scan", { path: targetDir }, ctx),
    executeCoreTool("super_mesh", args.orgRoot ? { path: args.orgRoot } : {}, ctx),
  ]);

  const doctorReport = doctor.data as DoctorReport;
  const secretScanReport = secretScan.data as SecretScanReport;
  const meshReport = mesh.data as MeshReport;
  const metric = computeVerifyMetric(doctorReport, secretScanReport, meshReport, mesh.ok);
  const allPassed = doctor.ok && secretScan.ok && mesh.ok;

  return {
    ok: allPassed,
    summary: `Verify ${allPassed ? "PASSED" : "FAILED"}: [${metric.value}%] ${doctor.summary} | ${secretScan.summary} | ${mesh.summary}`,
    data: {
      loop: "verify" as const,
      ok: allPassed,
      targetDir,
      doctor: doctorReport,
      secretScan: secretScanReport,
      mesh: meshReport,
      metric,
    },
  };
}

async function prepareForgeArgs(
  action: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<
  | {
      ok: true;
      value: {
        orgRoot: string;
        realOrgRoot: string;
        allowedBase: string;
        activeRepoRoot: string;
        activeIsRepo: boolean;
        validatedOutDir: string | undefined;
        blueprint: ReturnType<typeof findSectorBlueprint>;
        brandName: string;
        allowlist: string[];
        requestedExecute: boolean;
        binding: ApprovalPlanBinding;
      };
    }
  | { ok: false; result: ToolExecutionResult }
> {
  const allowedBase = ctx.allowedBaseDir ? resolve(ctx.allowedBaseDir) : resolve(ctx.cwd);
  const hasExplicitPath = typeof args.path === "string" && args.path.trim().length > 0;
  const hasExplicitOut = typeof args.out === "string" && args.out.trim().length > 0;

  let candidateOrg: string;
  let validatedOutDir: string | undefined;
  let blueprint: ReturnType<typeof findSectorBlueprint>;
  let allowlist: string[];

  try {
    candidateOrg = hasExplicitPath
      ? await assertPathWithinBase(args.path as string, ctx.cwd, allowedBase, "path")
      : resolve(ctx.cwd);
    if (hasExplicitOut) {
      validatedOutDir = await assertPathWithinBase(args.out as string, ctx.cwd, allowedBase, "out");
    }
    blueprint = findSectorBlueprint(typeof args.sector === "string" ? args.sector : undefined);
    allowlist = normalizeAllowlist(args.allowlist);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      result: {
        ok: false,
        summary: `Validation error: ${message}`,
        data: { error: message },
      },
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

  const realOrgRoot = await resolveRealPath(orgRoot);
  const brandName = resolveSanitizedBrand(
    blueprint,
    typeof args.brand === "string" ? args.brand : undefined,
  );
  const requestedExecute = Boolean(args.execute);

  const binding: ApprovalPlanBinding = {
    action,
    targetRepos: allowlist,
    outDir: validatedOutDir ?? null,
    orgRoot: realOrgRoot,
    sector: blueprint.id,
    brand: brandName,
  };

  return {
    ok: true,
    value: {
      orgRoot,
      realOrgRoot,
      allowedBase,
      activeRepoRoot,
      activeIsRepo,
      validatedOutDir,
      blueprint,
      brandName,
      allowlist,
      requestedExecute,
      binding,
    },
  };
}

export function findToolByName(name: string): CoreToolDefinition | undefined {
  return CORE_TOOLS.find((tool) => tool.name === name);
}

export function findToolByCliCommand(command: string): CoreToolDefinition | undefined {
  return CORE_TOOLS.find((tool) => tool.cliCommand === command);
}

export function isMutatingToolCall(name: string, args: Record<string, unknown>): boolean {
  const tool = findToolByName(name);
  return Boolean(tool?.mutating && args.execute === true);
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
