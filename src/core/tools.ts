import { access, readdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { ForgePipelineError, runForgePipeline } from "./forge.ts";
import { assertPathWithinBase } from "./paths.ts";
import {
  HARD_MAX_REA_ITERATIONS,
  HARD_MAX_REA_TIMEOUT_MS,
  remediateLocalManifestoFindings,
  runReaLoop,
} from "./rea.ts";
import { probeMeshNode, runMeshWorkflow } from "../mcp/orchestrator.ts";
import type {
  CoreToolDefinition,
  DoctorCheck,
  DoctorReport,
  MeshNodeReport,
  MeshOrchestrationStep,
  MeshReport,
  ReaFinding,
  SecretScanOptions,
  SecretScanReport,
  ToolContext,
  ToolExecutionResult,
  ToolJsonSchema,
} from "../types.ts";

export class ToolArgumentValidationError extends Error {
  readonly toolName: string;
  readonly errors: string[];

  constructor(toolName: string, errors: string[]) {
    super(`Invalid arguments for ${toolName}: ${errors.join("; ")}`);
    this.name = "ToolArgumentValidationError";
    this.toolName = toolName;
    this.errors = errors;
  }
}

export function validateToolArguments(
  toolName: string,
  schema: ToolJsonSchema,
  args: unknown,
): Record<string, unknown> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new ToolArgumentValidationError(toolName, ["arguments must be a JSON object"]);
  }

  const record = args as Record<string, unknown>;
  const errors: string[] = [];
  const props = schema.properties ?? {};

  if (Array.isArray(schema.required)) {
    for (const reqKey of schema.required) {
      if (!(reqKey in record) || record[reqKey] === undefined) {
        errors.push(`missing required property "${reqKey}"`);
      }
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    const propSchema = props[key];
    if (!propSchema) {
      if (schema.additionalProperties === false) {
        errors.push(`unknown property "${key}"`);
      }
      continue;
    }

    const expectedType = propSchema.type;
    let typeOk = true;
    if (expectedType === "string") {
      typeOk = typeof value === "string";
    } else if (expectedType === "boolean") {
      typeOk = typeof value === "boolean";
    } else if (expectedType === "number") {
      typeOk = typeof value === "number" && Number.isFinite(value);
    } else if (expectedType === "integer") {
      typeOk = typeof value === "number" && Number.isInteger(value);
    } else if (expectedType === "array") {
      typeOk = Array.isArray(value);
    } else if (expectedType === "object") {
      typeOk = typeof value === "object" && value !== null && !Array.isArray(value);
    }

    if (!typeOk) {
      errors.push(`property "${key}" must be of type ${expectedType}`);
      continue;
    }

    if (typeof value === "number") {
      if (typeof propSchema.minimum === "number" && value < propSchema.minimum) {
        errors.push(`property "${key}" must be >= ${propSchema.minimum}`);
      }
      if (typeof propSchema.maximum === "number" && value > propSchema.maximum) {
        errors.push(`property "${key}" must be <= ${propSchema.maximum}`);
      }
    }

    if (
      Array.isArray(propSchema.enum) &&
      !propSchema.enum.includes(value as string | number | boolean)
    ) {
      errors.push(`property "${key}" must be one of: ${propSchema.enum.join(", ")}`);
    }
  }

  if (errors.length > 0) {
    throw new ToolArgumentValidationError(toolName, errors);
  }

  return record;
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
        maxDepth: {
          type: "integer",
          description: "Maximum directory traversal depth (default: 16).",
          minimum: 0,
        },
        maxFiles: {
          type: "integer",
          description: "Maximum number of files to scan before truncating (default: 5000).",
          minimum: 0,
        },
        maxFileBytes: {
          type: "integer",
          description: "Maximum single file size in bytes to read (default: 1048576).",
          minimum: 0,
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const targetDir = resolveTargetDir(args.path, ctx.cwd);
      const scanOpts: SecretScanOptions = {
        ...(typeof args.maxDepth === "number" ? { maxDepth: args.maxDepth } : {}),
        ...(typeof args.maxFiles === "number" ? { maxFiles: args.maxFiles } : {}),
        ...(typeof args.maxFileBytes === "number" ? { maxFileBytes: args.maxFileBytes } : {}),
      };
      const report = await ctx.backend.scanSecrets(targetDir, scanOpts);
      const truncSuffix = report.truncated ? `, truncated (${report.skippedFiles} skipped)` : "";
      return {
        ok: report.passed,
        summary: report.passed
          ? `Secret scan passed (${report.filesScanned} files scanned, 0 findings${truncSuffix})`
          : `Secret scan flagged ${report.findings.length} finding(s) across ${report.filesScanned} files${truncSuffix}`,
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
      "Run super_doctor, super_secret_scan, and super_mesh together in a bounded REA (Research, Engineer, Audit) loop.",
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
        autoRemediate: {
          type: "boolean",
          description:
            "When true, allow bounded local reversible Manifesto fixes (AGENTS.md, LICENSE, .gitignore, design/) during REA iterations.",
        },
        maxIterations: {
          type: "integer",
          description: `Maximum REA audit loop iterations (default: 3, hard cap: ${HARD_MAX_REA_ITERATIONS}).`,
          minimum: 1,
          maximum: HARD_MAX_REA_ITERATIONS,
        },
        timeoutMs: {
          type: "integer",
          description: `Wall-clock timeout in milliseconds for the REA loop (default: 15000, hard cap: ${HARD_MAX_REA_TIMEOUT_MS}).`,
          minimum: 1,
          maximum: HARD_MAX_REA_TIMEOUT_MS,
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const targetDir = resolveTargetDir(args.path, ctx.cwd);
      const autoRemediate = Boolean(args.autoRemediate);
      const maxIterations = typeof args.maxIterations === "number" ? args.maxIterations : undefined;
      const timeoutMs = typeof args.timeoutMs === "number" ? args.timeoutMs : undefined;

      interface VerifyAuditSnapshot {
        doctor: ToolExecutionResult;
        secretScan: ToolExecutionResult;
        mesh: ToolExecutionResult;
      }

      const rea = await runReaLoop<VerifyAuditSnapshot>({
        maxIterations,
        timeoutMs,
        autoRemediate,
        research: async () => {
          const [doctor, secretScan, mesh] = await Promise.all([
            executeCoreTool("super_doctor", { path: targetDir }, ctx),
            executeCoreTool("super_secret_scan", { path: targetDir }, ctx),
            executeCoreTool("super_mesh", args.orgRoot ? { path: args.orgRoot } : {}, ctx),
          ]);

          const doctorData = doctor.data as DoctorReport;
          const scanData = secretScan.data as SecretScanReport;
          const meshData = mesh.data as MeshReport;

          const findings: ReaFinding[] = [];
          for (const check of doctorData.checks) {
            if (!check.ok) {
              findings.push({
                id: `doctor:missing:${check.name}`,
                source: "doctor",
                severity: "error",
                message: `Missing Manifesto entry: ${check.name}`,
                fixable: true,
                remediation: check.remediation,
              });
            }
          }
          for (const finding of scanData.findings) {
            findings.push({
              id: `secret:${finding.file}:${finding.line}:${finding.rule}`,
              source: "secretScan",
              severity: "error",
              message: `Secret finding (${finding.rule}) at ${finding.file}:${finding.line}`,
              fixable: false,
            });
          }
          if (!mesh.ok) {
            findings.push({
              id: `mesh:unhealthy:${meshData.mode}`,
              source: "mesh",
              severity: "error",
              message: mesh.summary,
              fixable: false,
            });
          }

          const nextActions: string[] = [
            ...doctorData.checks
              .filter((c) => !c.ok && c.remediation)
              .map((c) => c.remediation as string),
            ...meshData.nextActions,
          ];

          return {
            passed: doctor.ok && secretScan.ok && mesh.ok,
            findings,
            nextActions,
            audit: { doctor, secretScan, mesh },
          };
        },
        engineer: async (findings) => remediateLocalManifestoFindings(targetDir, findings),
      });

      const { doctor, secretScan, mesh } = rea.finalAudit;
      const allPassed = rea.passed;
      const reaSummaryReport = {
        passed: rea.passed,
        iterationsRun: rea.iterationsRun,
        maxIterations: rea.maxIterations,
        timeoutMs: rea.timeoutMs,
        elapsedMs: rea.elapsedMs,
        stopReason: rea.stopReason,
        trace: rea.trace,
      };

      return {
        ok: allPassed,
        summary: `Verify ${allPassed ? "PASSED" : "FAILED"}: ${doctor.summary} | ${secretScan.summary} | ${mesh.summary}`,
        data: {
          targetDir,
          doctor: doctor.data,
          secretScan: secretScan.data,
          mesh: mesh.data,
          rea: reaSummaryReport,
        },
      };
    },
  },
  {
    name: "super_forge",
    cliCommand: "forge",
    description:
      "Run the 4-stage SuperProduct Factory pipeline with two-phase plan/confirmToken approval, path confinement, staging rollback, and REA verification.",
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
          description: "Output directory for forged product assembly and container files (confined within workspace root).",
        },
        path: {
          type: "string",
          description: "Optional super-oss organization root directory.",
        },
        execute: {
          type: "boolean",
          description: "When true, execute gh search/fork and devstack-box generation (requires confirmToken from dry-run plan); otherwise return dry-run plan.",
        },
        confirmToken: {
          type: "string",
          description: "Short-lived approval token returned by dry-run planning; required when execute is true.",
        },
        allowOverwrite: {
          type: "boolean",
          description: "When true, explicitly permit overwriting an existing non-empty output directory.",
        },
        autoRemediate: {
          type: "boolean",
          description: "When true, allow bounded local Manifesto remediation during post-execution REA verification.",
        },
        maxIterations: {
          type: "integer",
          description: `Maximum REA verification loop iterations (default: 3, hard cap: ${HARD_MAX_REA_ITERATIONS}).`,
          minimum: 1,
          maximum: HARD_MAX_REA_ITERATIONS,
        },
        commandTimeoutMs: {
          type: "integer",
          description: "Subprocess timeout in milliseconds for gh/node commands (default: 30000).",
          minimum: 1,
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
      const sectorLabel = typeof args.sector === "string" ? args.sector : "retail";
      const autoRemediate = Boolean(args.autoRemediate);
      const maxIterations = typeof args.maxIterations === "number" ? args.maxIterations : undefined;

      let stagedVerifyResult: ToolExecutionResult | null = null;
      let forgeReport: Awaited<ReturnType<typeof runForgePipeline>>;
      try {
        forgeReport = await runForgePipeline(
          {
            sector: typeof args.sector === "string" ? args.sector : undefined,
            query: typeof args.query === "string" ? args.query : undefined,
            brand: typeof args.brand === "string" ? args.brand : undefined,
            outDir: validatedOutDir,
            orgRoot,
            workspaceRoot: orgRoot,
            execute: requestedExecute,
            confirmToken: typeof args.confirmToken === "string" ? args.confirmToken : undefined,
            allowOverwrite: Boolean(args.allowOverwrite),
            commandTimeoutMs:
              typeof args.commandTimeoutMs === "number" ? args.commandTimeoutMs : undefined,
            verifyStaged:
              requestedExecute && validatedOutDir
                ? async (stagedDir: string) => {
                    const res = await executeCoreTool(
                      "super_verify",
                      {
                        path: stagedDir,
                        orgRoot,
                        ...(autoRemediate ? { autoRemediate: true } : {}),
                        ...(maxIterations !== undefined ? { maxIterations } : {}),
                      },
                      ctx,
                    );
                    stagedVerifyResult = res;
                    return { ok: res.ok, summary: res.summary, data: res.data };
                  }
                : undefined,
          },
          ctx.commandRunner,
        );
      } catch (err) {
        if (err instanceof ForgePipelineError) {
          return {
            ok: false,
            summary: `Forge [failed:${err.code}] (${sectorLabel}) -> ${err.message}`,
            data: {
              ...(err.report ?? {
                mode: requestedExecute ? "executed" : "dry-run",
                sector: sectorLabel,
              }),
              error: err.message,
              errorCode: err.code,
              failedStage: err.stage,
            },
          };
        }
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          summary: `Forge [failed] (${sectorLabel}) -> ${message}`,
          data: {
            mode: requestedExecute ? "executed" : "dry-run",
            sector: sectorLabel,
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

      const verify =
        stagedVerifyResult ??
        (await executeCoreTool(
          "super_verify",
          {
            path: verifyTarget,
            orgRoot,
            ...(autoRemediate ? { autoRemediate: true } : {}),
            ...(maxIterations !== undefined ? { maxIterations } : {}),
          },
          ctx,
        ));

      const discoverOk =
        !forgeReport.stages.discoverAndFork.error &&
        forgeReport.stages.discoverAndFork.forkTargets.every(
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
  const validated = validateToolArguments(tool.name, tool.inputSchema, args);
  return tool.execute(validated, ctx);
}
