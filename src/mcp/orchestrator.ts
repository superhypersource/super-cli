import { createHash, randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import {
  StdioMcpClient,
  type McpInitializeResult,
  type McpServerSpawnSpec,
  type McpToolCallOptions,
  type McpToolSpec,
} from "./client.ts";
import type {
  JsonRpcResponse,
  McpLogEntry,
  McpProgressUpdate,
  MeshBudgetErrorCode,
  MeshBudgets,
  MeshEnvelope,
  MeshOrchestrationResult,
  MeshOrchestrationStep,
  MeshProbeResult,
  MeshProgressEvent,
  MeshTraceSpan,
} from "../types.ts";

export const DEFAULT_MAX_HOPS = 12;
export const DEFAULT_MAX_DEPTH = 4;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const EXPECTED_MCP_PROTOCOL_VERSION = "2025-03-26";

const STEP_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const STEP_BINDING_PATTERN = /^\$steps\.([A-Za-z_][A-Za-z0-9_-]*)\.(.+)$/;
const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export interface MeshClientLike {
  initialize(timeoutMs?: number): Promise<McpInitializeResult>;
  ping(timeoutMs?: number): Promise<void>;
  listTools(timeoutMs?: number): Promise<McpToolSpec[]>;
  callTool(
    name: string,
    args?: Record<string, unknown>,
    options?: McpToolCallOptions,
  ): Promise<JsonRpcResponse>;
  close(): Promise<void>;
}

export interface MeshWorkflowRequest {
  orgRoot: string;
  steps: MeshOrchestrationStep[];
  budgets?: MeshBudgets;
  parentDeadlineMs?: number;
  traceId?: string;
  parentSpanId?: string;
  initialDepth?: number;
  initialHopCount?: number;
  initialVisitedEdges?: string[];
  nodeDirs?: Record<string, string>;
  nodeEnv?: Record<string, NodeJS.ProcessEnv>;
  dryRun?: boolean;
  allowMutations?: boolean;
  allowedMutatingTools?: string[];
}

export interface MeshWorkflowHooks {
  signal?: AbortSignal;
  emitProgress?: (update: McpProgressUpdate) => void;
  emitLog?: (entry: McpLogEntry) => void;
  clientFactory?: (nodeName: string, spec: McpServerSpawnSpec) => MeshClientLike;
  now?: () => number;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalizeValue(item)));
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== undefined) {
      sorted[key] = canonicalizeValue(obj[key]);
    }
  }
  return sorted;
}

/**
 * Produces deterministic canonical JSON with recursively sorted object keys.
 */
export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

/**
 * Computes a deterministic argument-aware edge key (`node:tool#<sha256>`)
 * for cycle detection across repeated tool invocations.
 */
export function computeEdgeKey(
  node: string,
  tool: string,
  args: Record<string, unknown> = {},
): string {
  const canonical = canonicalizeJson(args);
  const digest = createHash("sha256").update(canonical).digest("hex");
  return `${node}:${tool}#${digest}`;
}

function parsePathSegments(pathExpr: string): string[] | null {
  if (typeof pathExpr !== "string" || pathExpr.length === 0) {
    return null;
  }
  if (pathExpr.startsWith(".") || pathExpr.endsWith(".") || pathExpr.includes("..")) {
    return null;
  }

  const segments: string[] = [];
  let i = 0;
  while (i < pathExpr.length) {
    if (pathExpr[i] === ".") {
      i += 1;
      continue;
    }
    if (pathExpr[i] === "[") {
      const closeIdx = pathExpr.indexOf("]", i + 1);
      if (closeIdx === -1) return null;
      const indexStr = pathExpr.slice(i + 1, closeIdx);
      if (!/^\d+$/.test(indexStr)) return null;
      segments.push(indexStr);
      i = closeIdx + 1;
      if (i < pathExpr.length && pathExpr[i] !== "." && pathExpr[i] !== "[") {
        return null;
      }
      continue;
    }

    let end = i;
    while (end < pathExpr.length && pathExpr[end] !== "." && pathExpr[end] !== "[") {
      if (pathExpr[end] === "]") return null;
      end += 1;
    }
    const seg = pathExpr.slice(i, end);
    if (seg.length === 0 || FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      return null;
    }
    segments.push(seg);
    i = end;
  }

  return segments.length > 0 ? segments : null;
}

function resolvePathValue(
  root: unknown,
  segments: string[],
): { found: true; value: unknown } | { found: false; missingSegment: string } {
  let current: unknown = root;
  for (const seg of segments) {
    if (current === null || current === undefined || typeof current !== "object") {
      return { found: false, missingSegment: seg };
    }
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(seg)) {
        return { found: false, missingSegment: seg };
      }
      const idx = Number(seg);
      if (idx < 0 || idx >= current.length) {
        return { found: false, missingSegment: seg };
      }
      current = current[idx];
    } else {
      const record = current as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, seg)) {
        return { found: false, missingSegment: seg };
      }
      current = record[seg];
    }
  }
  return { found: true, value: current };
}

function extractStepPayload(result: unknown): unknown {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return result;
  }
  const obj = result as Record<string, unknown>;
  if (obj.structuredContent !== undefined) {
    return obj.structuredContent;
  }
  if (Array.isArray(obj.content)) {
    for (const item of obj.content) {
      if (
        typeof item === "object" &&
        item !== null &&
        (item as { type?: unknown }).type === "text" &&
        typeof (item as { text?: unknown }).text === "string"
      ) {
        const text = (item as { text: string }).text;
        try {
          return JSON.parse(text);
        } catch {
          return result;
        }
      }
    }
  }
  return result;
}

function resolveBindingValue(value: unknown, stepOutputs: Map<string, unknown>): unknown {
  if (typeof value === "string") {
    if (value === "$steps" || value.startsWith("$steps.")) {
      const match = STEP_BINDING_PATTERN.exec(value);
      if (!match) {
        throw new Error(`Invalid step binding expression "${value}": expected "$steps.<id>.<path>"`);
      }
      const [, stepId, pathExpr] = match;
      const segments = parsePathSegments(pathExpr);
      if (!segments) {
        throw new Error(`Unparseable step binding path "${pathExpr}" in "${value}"`);
      }
      if (!stepOutputs.has(stepId)) {
        throw new Error(
          `Missing step output reference "${value}": step "${stepId}" has not produced outputs`,
        );
      }
      const lookup = resolvePathValue(stepOutputs.get(stepId), segments);
      if (!lookup.found) {
        throw new Error(
          `Unresolved step binding "${value}": path segment "${lookup.missingSegment}" not found`,
        );
      }
      return lookup.value;
    }
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => resolveBindingValue(item, stepOutputs));
  }

  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = resolveBindingValue(entry, stepOutputs);
    }
    return out;
  }

  return value;
}

function resolveStepArguments(
  args: Record<string, unknown>,
  stepOutputs: Map<string, unknown>,
): Record<string, unknown> {
  return resolveBindingValue(args, stepOutputs) as Record<string, unknown>;
}

function extractDeclaredOutputs(step: MeshOrchestrationStep, rawResult: unknown): unknown {
  const payload = extractStepPayload(rawResult);
  if (!step.outputs) {
    return payload;
  }

  const resolved: Record<string, unknown> = {};
  for (const [outputKey, sourcePath] of Object.entries(step.outputs)) {
    const segments = parsePathSegments(sourcePath);
    if (!segments) {
      throw new Error(
        `Invalid output path "${sourcePath}" for output "${outputKey}" on step "${step.id ?? step.tool}"`,
      );
    }
    let lookup = resolvePathValue(payload, segments);
    if (!lookup.found && payload !== rawResult) {
      lookup = resolvePathValue(rawResult, segments);
    }
    if (!lookup.found) {
      throw new Error(
        `Step "${step.id ?? step.tool}" output "${outputKey}" could not resolve path "${sourcePath}" (missing "${lookup.missingSegment}")`,
      );
    }
    resolved[outputKey] = lookup.value;
  }
  return resolved;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the stdio MCP server spawn command for a known superhypersource repository node.
 * Returns null if the node does not have a runnable MCP server entrypoint.
 */
export async function resolveNodeServerSpec(
  nodeName: string,
  nodeDir: string,
  envOverrides?: NodeJS.ProcessEnv,
): Promise<McpServerSpawnSpec | null> {
  const dir = resolve(nodeDir);
  const envField = envOverrides ? { env: { ...envOverrides } } : {};

  switch (nodeName) {
    case "super-cli": {
      const cliEntry = resolve(dir, "src", "cli.ts");
      const mcpEntry = resolve(dir, "src", "mcp", "server.ts");
      if ((await fileExists(cliEntry)) && (await fileExists(mcpEntry))) {
        return { command: process.execPath, args: [cliEntry, "mcp"], cwd: dir, ...envField };
      }
      return null;
    }

    case "hypergit": {
      const distEntry = resolve(dir, "dist-cli", "mcp", "server.js");
      if (await fileExists(distEntry)) {
        return { command: process.execPath, args: [distEntry, "--demo"], cwd: dir, ...envField };
      }
      return null;
    }

    case "devstack-box": {
      const binEntry = resolve(dir, "bin", "devstack.js");
      const mcpEntry = resolve(dir, "src", "mcp.js");
      if ((await fileExists(binEntry)) && (await fileExists(mcpEntry))) {
        return { command: process.execPath, args: [binEntry, "--mcp"], cwd: dir, ...envField };
      }
      return null;
    }

    case "repostitch": {
      const mcpEntry = resolve(dir, "bin", "repostitch-mcp.mjs");
      if (await fileExists(mcpEntry)) {
        return { command: process.execPath, args: [mcpEntry], cwd: dir, ...envField };
      }
      return null;
    }

    default:
      return null;
  }
}

/**
 * Performs a live stdio MCP handshake (initialize -> notifications/initialized -> ping -> tools/list)
 * against a sibling node repository.
 */
export async function probeMeshNode(
  nodeName: string,
  nodeDir: string,
  options: { timeoutMs?: number; signal?: AbortSignal; clientFactory?: (spec: McpServerSpawnSpec) => MeshClientLike } = {},
): Promise<MeshProbeResult> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const spec = await resolveNodeServerSpec(nodeName, nodeDir);
  if (!spec) {
    return {
      attempted: false,
      ok: false,
      error: `No runnable MCP server entrypoint found for node "${nodeName}" in ${nodeDir}`,
    };
  }

  const startedAt = Date.now();
  const client = options.clientFactory ? options.clientFactory(spec) : new StdioMcpClient(spec);
  try {
    if (options.signal?.aborted) {
      throw new Error("Probe aborted");
    }
    const init = await client.initialize(timeoutMs);
    if (init.protocolVersion !== EXPECTED_MCP_PROTOCOL_VERSION) {
      return {
        attempted: true,
        ok: false,
        protocolVersion: init.protocolVersion,
        capabilities: init.capabilities,
        serverInfo: init.serverInfo,
        latencyMs: Date.now() - startedAt,
        error: `Protocol version mismatch: expected ${EXPECTED_MCP_PROTOCOL_VERSION}, got ${init.protocolVersion}`,
      };
    }

    await client.ping(timeoutMs);
    const tools = await client.listTools(timeoutMs);
    const hasToolsCap = Boolean(init.capabilities && typeof init.capabilities.tools === "object");
    const hasLoggingCap = Boolean(init.capabilities && typeof init.capabilities.logging === "object");

    return {
      attempted: true,
      ok: hasToolsCap && hasLoggingCap && tools.length > 0,
      protocolVersion: init.protocolVersion,
      capabilities: init.capabilities,
      tools: tools.map((t) => t.name),
      serverInfo: init.serverInfo,
      latencyMs: Date.now() - startedAt,
      ...(hasToolsCap && hasLoggingCap && tools.length > 0
        ? {}
        : {
            error: `Server missing required capabilities or tools (toolsCap=${String(hasToolsCap)}, loggingCap=${String(hasLoggingCap)}, toolCount=${tools.length})`,
          }),
    };
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await client.close();
  }
}

interface ResolvedBudgets {
  maxHops: number;
  maxDepth: number;
  timeoutMs: number;
}

/**
 * Validates orchestrator budgets fail-closed. Rejects non-positive, NaN, or non-finite values.
 */
export function resolveAndValidateBudgets(
  budgets?: MeshBudgets,
): { ok: true; value: ResolvedBudgets } | { ok: false; error: string } {
  const maxHops = budgets?.maxHops === undefined ? DEFAULT_MAX_HOPS : budgets.maxHops;
  const maxDepth = budgets?.maxDepth === undefined ? DEFAULT_MAX_DEPTH : budgets.maxDepth;
  const timeoutMs = budgets?.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : budgets.timeoutMs;

  if (typeof maxHops !== "number" || !Number.isInteger(maxHops) || maxHops <= 0) {
    return { ok: false, error: `Invalid maxHops budget (${String(maxHops)}): must be a positive integer` };
  }
  if (typeof maxDepth !== "number" || !Number.isInteger(maxDepth) || maxDepth <= 0) {
    return { ok: false, error: `Invalid maxDepth budget (${String(maxDepth)}): must be a positive integer` };
  }
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { ok: false, error: `Invalid timeoutMs budget (${String(timeoutMs)}): must be a positive finite number` };
  }

  return {
    ok: true,
    value: { maxHops, maxDepth, timeoutMs },
  };
}

/**
 * Executes a bounded multi-repo MCP workflow across sibling nodes with hop limits,
 * depth limits, wall-clock deadlines, cycle detection, cancellation propagation,
 * and structured trace output.
 */
export async function runMeshWorkflow(
  request: MeshWorkflowRequest,
  hooks: MeshWorkflowHooks = {},
): Promise<MeshOrchestrationResult> {
  const now = hooks.now ?? Date.now;
  const traceId = request.traceId?.trim() || `trace-${randomUUID().slice(0, 12)}`;
  const initialDepth = request.initialDepth ?? 1;
  const initialHopCount = request.initialHopCount ?? 0;
  const visitedEdges = [...(request.initialVisitedEdges ?? [])];
  const trace: MeshTraceSpan[] = [];

  const budgetCheck = resolveAndValidateBudgets(request.budgets);
  if (!budgetCheck.ok) {
    return {
      ok: false,
      traceId,
      budgets: {
        maxHops: DEFAULT_MAX_HOPS,
        maxDepth: DEFAULT_MAX_DEPTH,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        deadlineMs: now(),
      },
      hopCount: initialHopCount,
      depth: initialDepth,
      visitedEdges,
      trace,
      budgetCode: "INVALID_BUDGET",
      error: budgetCheck.error,
    };
  }

  const { maxHops, maxDepth, timeoutMs } = budgetCheck.value;
  const computedDeadlineMs = now() + timeoutMs;
  const deadlineMs =
    typeof request.parentDeadlineMs === "number" && Number.isFinite(request.parentDeadlineMs)
      ? Math.min(computedDeadlineMs, request.parentDeadlineMs)
      : computedDeadlineMs;
  let hopCount = initialHopCount;
  const depth = initialDepth;
  const stepOutputs = new Map<string, unknown>();

  const makeFailure = (budgetCode: MeshBudgetErrorCode, error: string): MeshOrchestrationResult => ({
    ok: false,
    traceId,
    budgets: { maxHops, maxDepth, timeoutMs, deadlineMs },
    hopCount,
    depth,
    visitedEdges,
    trace,
    ...(request.dryRun ? { dryRun: true } : {}),
    ...(stepOutputs.size > 0 ? { outputs: Object.fromEntries(stepOutputs) } : {}),
    budgetCode,
    error,
  });

  // Validate step IDs and output mappings fail-closed before dispatching any hops.
  const seenStepIds = new Set<string>();
  for (let i = 0; i < request.steps.length; i += 1) {
    const step = request.steps[i];
    if (step.id !== undefined) {
      if (typeof step.id !== "string" || !STEP_ID_PATTERN.test(step.id)) {
        return makeFailure(
          "INVALID_BUDGET",
          `Invalid step id "${String(step.id)}" at index ${i}: must match ${STEP_ID_PATTERN.source}`,
        );
      }
      if (seenStepIds.has(step.id)) {
        return makeFailure("INVALID_BUDGET", `Duplicate step id "${step.id}" in workflow`);
      }
      seenStepIds.add(step.id);
    }
    if (step.outputs !== undefined) {
      if (!step.id) {
        return makeFailure(
          "INVALID_BUDGET",
          `Step at index ${i} (${step.node}:${step.tool}) declares outputs without a step id`,
        );
      }
      for (const [outputKey, sourcePath] of Object.entries(step.outputs)) {
        if (!parsePathSegments(sourcePath)) {
          return makeFailure(
            "INVALID_BUDGET",
            `Invalid output path "${String(sourcePath)}" for output "${outputKey}" on step "${step.id}"`,
          );
        }
      }
    }
  }

  if (depth > maxDepth) {
    return makeFailure(
      "MAX_DEPTH_EXCEEDED",
      `Recursion depth ${depth} exceeds maxDepth budget (${maxDepth})`,
    );
  }

  const activeClients = new Map<string, MeshClientLike>();
  const nodeTools = new Map<string, Map<string, McpToolSpec>>();
  const abortController = new AbortController();

  const onExternalAbort = () => {
    abortController.abort(hooks.signal?.reason ?? "Orchestrator cancelled");
  };
  if (hooks.signal?.aborted) {
    return makeFailure("CANCELLED", "Workflow cancelled before execution");
  }
  hooks.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const getOrCreateClient = async (nodeName: string): Promise<MeshClientLike> => {
    const existing = activeClients.get(nodeName);
    if (existing) return existing;

    const nodeDir = request.nodeDirs?.[nodeName] ?? resolve(request.orgRoot, nodeName);
    const spec = await resolveNodeServerSpec(nodeName, nodeDir, request.nodeEnv?.[nodeName]);
    if (!spec) {
      throw new Error(`Node "${nodeName}" has no runnable MCP server entrypoint in ${nodeDir}`);
    }

    const client = hooks.clientFactory
      ? hooks.clientFactory(nodeName, spec)
      : new StdioMcpClient(spec);
    activeClients.set(nodeName, client);

    const remainingMs = Math.max(1, deadlineMs - now());
    const init = await client.initialize(remainingMs);
    if (init.protocolVersion !== EXPECTED_MCP_PROTOCOL_VERSION) {
      throw new Error(
        `Node "${nodeName}" reported protocolVersion "${init.protocolVersion}", expected "${EXPECTED_MCP_PROTOCOL_VERSION}"`,
      );
    }

    const listRemainingMs = Math.max(1, deadlineMs - now());
    const tools = await client.listTools(listRemainingMs);
    nodeTools.set(
      nodeName,
      new Map(tools.map((toolSpec) => [toolSpec.name, toolSpec])),
    );

    return client;
  };

  const isToolReadOnly = (nodeName: string, toolName: string): boolean => {
    return nodeTools.get(nodeName)?.get(toolName)?.annotations?.readOnlyHint === true;
  };

  const isMutatingToolApproved = (nodeName: string, toolName: string): boolean => {
    if (request.allowMutations === true) return true;
    if (!Array.isArray(request.allowedMutatingTools)) return false;
    return (
      request.allowedMutatingTools.includes(`${nodeName}:${toolName}`) ||
      request.allowedMutatingTools.includes(toolName)
    );
  };

  try {
    for (let i = 0; i < request.steps.length; i += 1) {
      const step = request.steps[i];
      const baseEdge = `${step.node}:${step.tool}`;
      const spanId = `${traceId}-span-${i + 1}`;
      const stepStartMs = now();

      if (abortController.signal.aborted) {
        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge: baseEdge,
          hopIndex: hopCount,
          depth,
          status: "cancelled",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: 0,
          progressEvents: [],
          error: "Cancelled before dispatch",
        });
        return makeFailure("CANCELLED", "Workflow cancelled");
      }

      if (stepStartMs >= deadlineMs) {
        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge: baseEdge,
          hopIndex: hopCount,
          depth,
          status: "blocked",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: 0,
          progressEvents: [],
          error: `Wall-clock deadline (${timeoutMs}ms) exceeded`,
        });
        return makeFailure("DEADLINE_EXCEEDED", `Workflow exceeded wall-clock deadline of ${timeoutMs}ms`);
      }

      if (hopCount >= maxHops) {
        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge: baseEdge,
          hopIndex: hopCount,
          depth,
          status: "blocked",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: 0,
          progressEvents: [],
          error: `Hop budget exhausted (${hopCount}/${maxHops})`,
        });
        return makeFailure(
          "MAX_HOPS_EXCEEDED",
          `Workflow exceeded maxHops budget (${maxHops}) before invoking ${baseEdge}`,
        );
      }

      let resolvedArgs: Record<string, unknown>;
      try {
        resolvedArgs = resolveStepArguments(step.arguments ?? {}, stepOutputs);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge: baseEdge,
          hopIndex: hopCount,
          depth,
          status: "error",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: now() - stepStartMs,
          progressEvents: [],
          error: message,
        });
        return makeFailure("TOOL_EXECUTION_FAILED", message);
      }

      const edge = computeEdgeKey(step.node, step.tool, resolvedArgs);

      if (visitedEdges.includes(edge) || visitedEdges.includes(baseEdge)) {
        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge,
          hopIndex: hopCount,
          depth,
          status: "blocked",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: 0,
          progressEvents: [],
          error: `Cycle detected on edge ${edge}`,
        });
        return makeFailure(
          "CYCLE_DETECTED",
          `Cycle detected: edge "${edge}" was already visited in trace ${traceId}`,
        );
      }

      visitedEdges.push(edge);
      hopCount += 1;
      const progressEvents: MeshProgressEvent[] = [];
      const progressToken = `${spanId}-progress`;

      const meshMeta: MeshEnvelope = {
        traceId,
        parentSpanId: spanId,
        hopCount,
        maxHops,
        depth,
        maxDepth,
        deadlineMs,
        visitedEdges: [...visitedEdges],
      };

      hooks.emitLog?.({
        level: "info",
        logger: "super-cli.orchestrator",
        data: { event: "mesh_hop_dispatch", traceId, spanId, edge, hopCount, maxHops, depth },
      });
      hooks.emitProgress?.({
        progress: i,
        total: request.steps.length,
        message: `Dispatching ${baseEdge} (hop ${hopCount}/${maxHops})`,
      });

      let client: MeshClientLike;
      try {
        client = await getOrCreateClient(step.node);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge,
          hopIndex: hopCount,
          depth,
          status: "error",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: now() - stepStartMs,
          progressEvents,
          error: message,
        });
        return makeFailure("NODE_UNAVAILABLE", message);
      }

      const remainingMs = deadlineMs - now();
      if (remainingMs <= 0) {
        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge,
          hopIndex: hopCount,
          depth,
          status: "cancelled",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: now() - stepStartMs,
          progressEvents,
          error: `Deadline exceeded before calling ${edge}`,
        });
        return makeFailure("DEADLINE_EXCEEDED", `Workflow exceeded wall-clock deadline of ${timeoutMs}ms`);
      }

      const readOnly = isToolReadOnly(step.node, step.tool);
      if (!readOnly) {
        if (request.dryRun) {
          trace.push({
            spanId,
            parentSpanId: request.parentSpanId,
            node: step.node,
            tool: step.tool,
            edge,
            hopIndex: hopCount,
            depth,
            status: "dry_run",
            dryRun: true,
            startedAt: new Date(stepStartMs).toISOString(),
            durationMs: now() - stepStartMs,
            progressEvents,
            result: {
              dryRun: true,
              planned: true,
              node: step.node,
              tool: step.tool,
              arguments: resolvedArgs,
            },
          });
          continue;
        }

        if (!isMutatingToolApproved(step.node, step.tool)) {
          const message = `Policy denied: mutating tool "${baseEdge}" requires explicit approval (allowMutations: true or allowedMutatingTools) or dryRun: true`;
          trace.push({
            spanId,
            parentSpanId: request.parentSpanId,
            node: step.node,
            tool: step.tool,
            edge,
            hopIndex: hopCount,
            depth,
            status: "blocked",
            startedAt: new Date(stepStartMs).toISOString(),
            durationMs: now() - stepStartMs,
            progressEvents,
            error: message,
          });
          return makeFailure("POLICY_DENIED", message);
        }
      }

      try {
        const rpcRes = await client.callTool(step.tool, resolvedArgs, {
          meta: {
            progressToken,
            mesh: meshMeta,
          },
          timeoutMs: remainingMs,
          signal: abortController.signal,
          onProgress: (ev) => {
            progressEvents.push(ev);
          },
          onLog: (logEntry) => {
            hooks.emitLog?.({
              level: "info",
              logger: `mesh.${step.node}`,
              data: logEntry,
            });
          },
        });

        if (rpcRes.error) {
          const message = `JSON-RPC error ${rpcRes.error.code}: ${rpcRes.error.message}`;
          trace.push({
            spanId,
            parentSpanId: request.parentSpanId,
            node: step.node,
            tool: step.tool,
            edge,
            hopIndex: hopCount,
            depth,
            status: "error",
            startedAt: new Date(stepStartMs).toISOString(),
            durationMs: now() - stepStartMs,
            progressEvents,
            error: message,
          });
          return makeFailure("TOOL_EXECUTION_FAILED", message);
        }

        const resultObj = rpcRes.result as { isError?: boolean } | undefined;
        const isToolError = Boolean(resultObj?.isError);

        if (!isToolError && step.id) {
          try {
            const extracted = extractDeclaredOutputs(step, rpcRes.result);
            stepOutputs.set(step.id, extracted);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            trace.push({
              spanId,
              parentSpanId: request.parentSpanId,
              node: step.node,
              tool: step.tool,
              edge,
              hopIndex: hopCount,
              depth,
              status: "error",
              startedAt: new Date(stepStartMs).toISOString(),
              durationMs: now() - stepStartMs,
              progressEvents,
              result: rpcRes.result,
              error: message,
            });
            return makeFailure("TOOL_EXECUTION_FAILED", message);
          }
        }

        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge,
          hopIndex: hopCount,
          depth,
          status: isToolError ? "error" : "ok",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: now() - stepStartMs,
          progressEvents,
          result: rpcRes.result,
          ...(isToolError ? { error: `Tool ${baseEdge} returned isError: true` } : {}),
        });

        if (isToolError) {
          return makeFailure("TOOL_EXECUTION_FAILED", `Tool ${baseEdge} reported an error`);
        }
      } catch (err) {
        const errName = err instanceof Error ? err.name : "";
        const message = err instanceof Error ? err.message : String(err);
        const isTimeout = errName === "TimeoutError" || now() >= deadlineMs;
        const isAbort = errName === "AbortError" || abortController.signal.aborted;

        trace.push({
          spanId,
          parentSpanId: request.parentSpanId,
          node: step.node,
          tool: step.tool,
          edge,
          hopIndex: hopCount,
          depth,
          status: isAbort || isTimeout ? "cancelled" : "error",
          startedAt: new Date(stepStartMs).toISOString(),
          durationMs: now() - stepStartMs,
          progressEvents,
          error: message,
        });

        if (isAbort) {
          return makeFailure("CANCELLED", message);
        }
        if (isTimeout) {
          return makeFailure("DEADLINE_EXCEEDED", message);
        }
        return makeFailure("TOOL_EXECUTION_FAILED", message);
      }
    }

    hooks.emitProgress?.({
      progress: request.steps.length,
      total: request.steps.length,
      message: `Completed ${request.steps.length} mesh step(s)`,
    });

    return {
      ok: true,
      traceId,
      budgets: { maxHops, maxDepth, timeoutMs, deadlineMs },
      hopCount,
      depth,
      visitedEdges,
      trace,
      ...(request.dryRun ? { dryRun: true } : {}),
      ...(stepOutputs.size > 0 ? { outputs: Object.fromEntries(stepOutputs) } : {}),
    };
  } finally {
    hooks.signal?.removeEventListener("abort", onExternalAbort);
    await Promise.allSettled([...activeClients.values()].map((client) => client.close()));
    activeClients.clear();
  }
}
