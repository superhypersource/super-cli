import { randomUUID } from "node:crypto";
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

export interface ResolveNodeServerOptions {
  hypergitWriteMode?: boolean;
  hypergitRepoPath?: string;
}

export interface MeshWorkflowRequest {
  orgRoot: string;
  steps: MeshOrchestrationStep[];
  budgets?: MeshBudgets;
  traceId?: string;
  parentSpanId?: string;
  initialDepth?: number;
  initialHopCount?: number;
  initialVisitedEdges?: string[];
  nodeDirs?: Record<string, string>;
  hypergitWriteMode?: boolean;
  hypergitRepoPath?: string;
}

export interface MeshWorkflowHooks {
  signal?: AbortSignal;
  emitProgress?: (update: McpProgressUpdate) => void;
  emitLog?: (entry: McpLogEntry) => void;
  clientFactory?: (nodeName: string, spec: McpServerSpawnSpec) => MeshClientLike;
  now?: () => number;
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
  options: ResolveNodeServerOptions = {},
): Promise<McpServerSpawnSpec | null> {
  const dir = resolve(nodeDir);

  switch (nodeName) {
    case "super-cli": {
      const cliEntry = resolve(dir, "src", "cli.ts");
      const mcpEntry = resolve(dir, "src", "mcp", "server.ts");
      if ((await fileExists(cliEntry)) && (await fileExists(mcpEntry))) {
        return { command: process.execPath, args: [cliEntry, "mcp"], cwd: dir };
      }
      return null;
    }

    case "hypergit": {
      const distEntry = resolve(dir, "dist-cli", "mcp", "server.js");
      if (await fileExists(distEntry)) {
        const writeMode =
          options.hypergitWriteMode ??
          (Boolean(options.hypergitRepoPath) || process.env.SUPER_HYPERGIT_WRITE_MODE === "1");
        const args = [distEntry];
        if (!writeMode) {
          args.push("--demo");
        }
        if (options.hypergitRepoPath) {
          args.push("--repo", resolve(options.hypergitRepoPath));
        }
        return { command: process.execPath, args, cwd: dir };
      }
      return null;
    }

    case "devstack-box": {
      const binEntry = resolve(dir, "bin", "devstack.js");
      const mcpEntry = resolve(dir, "src", "mcp.js");
      if ((await fileExists(binEntry)) && (await fileExists(mcpEntry))) {
        return { command: process.execPath, args: [binEntry, "--mcp"], cwd: dir };
      }
      return null;
    }

    case "repostitch": {
      const mcpEntry = resolve(dir, "bin", "repostitch-mcp.mjs");
      if (await fileExists(mcpEntry)) {
        return { command: process.execPath, args: [mcpEntry], cwd: dir };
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
  const deadlineMs = now() + timeoutMs;
  let hopCount = initialHopCount;
  const depth = initialDepth;

  const makeFailure = (budgetCode: MeshBudgetErrorCode, error: string): MeshOrchestrationResult => ({
    ok: false,
    traceId,
    budgets: { maxHops, maxDepth, timeoutMs, deadlineMs },
    hopCount,
    depth,
    visitedEdges,
    trace,
    budgetCode,
    error,
  });

  if (depth > maxDepth) {
    return makeFailure(
      "MAX_DEPTH_EXCEEDED",
      `Recursion depth ${depth} exceeds maxDepth budget (${maxDepth})`,
    );
  }

  const activeClients = new Map<string, MeshClientLike>();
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
    const spec = await resolveNodeServerSpec(nodeName, nodeDir, {
      hypergitWriteMode: request.hypergitWriteMode,
      hypergitRepoPath: request.hypergitRepoPath,
    });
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
    return client;
  };

  try {
    for (let i = 0; i < request.steps.length; i += 1) {
      const step = request.steps[i];
      const edge = `${step.node}:${step.tool}`;
      const spanId = `${traceId}-span-${i + 1}`;
      const stepStartMs = now();

      if (abortController.signal.aborted) {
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
          edge,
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
          edge,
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
          `Workflow exceeded maxHops budget (${maxHops}) before invoking ${edge}`,
        );
      }

      if (visitedEdges.includes(edge)) {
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
        message: `Dispatching ${edge} (hop ${hopCount}/${maxHops})`,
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

      try {
        const rpcRes = await client.callTool(step.tool, step.arguments ?? {}, {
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
          ...(isToolError ? { error: `Tool ${edge} returned isError: true` } : {}),
        });

        if (isToolError) {
          return makeFailure("TOOL_EXECUTION_FAILED", `Tool ${edge} reported an error`);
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
    };
  } finally {
    hooks.signal?.removeEventListener("abort", onExternalAbort);
    await Promise.allSettled([...activeClients.values()].map((client) => client.close()));
    activeClients.clear();
  }
}
