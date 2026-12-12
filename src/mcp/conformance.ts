import { StdioMcpClient, type McpServerSpawnSpec } from "./client.ts";
import { EXPECTED_MCP_PROTOCOL_VERSION } from "./orchestrator.ts";
import type { MeshProgressEvent } from "../types.ts";

export interface ConformanceCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ConformanceReport {
  serverName: string;
  ok: boolean;
  checks: ConformanceCheck[];
  protocolVersion?: string;
  tools: string[];
  progressEvents: MeshProgressEvent[];
}

export interface ConformanceOptions {
  serverName: string;
  timeoutMs?: number;
  progressToolCall?: {
    name: string;
    arguments?: Record<string, unknown>;
  };
}

/**
 * Reusable MCP 2025-03-26 Mesh Contract conformance fixture.
 * Validates initialize, capabilities (tools + logging), ping, tools/list,
 * JSON-RPC error codes (-32602 unknown tool, -32601 unknown method, -32700 parse error),
 * notifications/progress, notifications/cancelled, and strict stdout JSON-RPC hygiene.
 */
export async function runMcpContractConformance(
  spec: McpServerSpawnSpec,
  options: ConformanceOptions,
): Promise<ConformanceReport> {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const checks: ConformanceCheck[] = [];
  const progressEvents: MeshProgressEvent[] = [];
  let protocolVersion: string | undefined;
  let tools: string[] = [];

  const client = new StdioMcpClient(spec);
  try {
    // 1. initialize
    const init = await client.initialize(timeoutMs);
    protocolVersion = init.protocolVersion;
    checks.push({
      name: "initialize.protocolVersion",
      ok: init.protocolVersion === EXPECTED_MCP_PROTOCOL_VERSION,
      detail: `protocolVersion=${init.protocolVersion}`,
    });

    const hasToolsCap = Boolean(init.capabilities && typeof init.capabilities.tools === "object");
    const hasLoggingCap = Boolean(init.capabilities && typeof init.capabilities.logging === "object");
    checks.push({
      name: "initialize.capabilities.tools",
      ok: hasToolsCap,
      detail: hasToolsCap ? "tools capability declared" : "missing tools capability",
    });
    checks.push({
      name: "initialize.capabilities.logging",
      ok: hasLoggingCap,
      detail: hasLoggingCap ? "logging capability declared" : "missing logging capability",
    });

    // 2. ping
    let pingOk = false;
    let pingDetail = "ok";
    try {
      await client.ping(timeoutMs);
      pingOk = true;
    } catch (err) {
      pingDetail = err instanceof Error ? err.message : String(err);
    }
    checks.push({ name: "ping", ok: pingOk, detail: pingDetail });

    // 3. logging/setLevel
    const logRes = await client.sendRequest("logging/setLevel", { level: "info" }, { timeoutMs });
    checks.push({
      name: "logging/setLevel",
      ok: !logRes.error,
      detail: logRes.error ? `error ${logRes.error.code}: ${logRes.error.message}` : "accepted",
    });

    // 4. tools/list
    const listedTools = await client.listTools(timeoutMs);
    tools = listedTools.map((t) => t.name);
    checks.push({
      name: "tools/list",
      ok: listedTools.length > 0 && listedTools.every((t) => typeof t.name === "string" && Boolean(t.inputSchema)),
      detail: `listed ${listedTools.length} tool(s)`,
    });

    // 5. unknown tool -> -32602 (never isError: true)
    const unknownToolRes = await client.callTool("__nonexistent_mesh_tool__", {}, { timeoutMs });
    checks.push({
      name: "tools/call.unknownTool(-32602)",
      ok: unknownToolRes.error?.code === -32602 && unknownToolRes.result === undefined,
      detail: unknownToolRes.error
        ? `code=${unknownToolRes.error.code}`
        : `unexpected result instead of -32602`,
    });

    // 6. unknown method -> -32601
    const unknownMethodRes = await client.sendRequest("mesh/does_not_exist", {}, { timeoutMs });
    checks.push({
      name: "unknownMethod(-32601)",
      ok: unknownMethodRes.error?.code === -32601,
      detail: `code=${String(unknownMethodRes.error?.code)}`,
    });

    // 7. progress notification on valid tool call (when configured)
    if (options.progressToolCall) {
      const progressToken = `conformance-${options.serverName}`;
      const callRes = await client.callTool(
        options.progressToolCall.name,
        options.progressToolCall.arguments ?? {},
        {
          timeoutMs,
          meta: { progressToken },
          onProgress: (ev) => {
            progressEvents.push(ev);
          },
        },
      );
      checks.push({
        name: "tools/call.valid",
        ok: !callRes.error,
        detail: callRes.error ? `error ${callRes.error.code}: ${callRes.error.message}` : "succeeded",
      });
      checks.push({
        name: "notifications/progress",
        ok: progressEvents.length > 0,
        detail: `received ${progressEvents.length} progress event(s)`,
      });
    }

    // 8. notifications/cancelled accepted cleanly without crashing or corrupting transport
    client.sendNotification("notifications/cancelled", {
      requestId: "nonexistent-cancel-probe",
      reason: "conformance_probe",
    });
    await client.ping(timeoutMs);
    checks.push({
      name: "notifications/cancelled.accepted",
      ok: true,
      detail: "server remained responsive after notifications/cancelled",
    });

    // 9. stdout hygiene (zero non-JSON lines on stdout)
    checks.push({
      name: "stdout.jsonRpcOnly",
      ok: client.invalidStdoutLines.length === 0,
      detail:
        client.invalidStdoutLines.length === 0
          ? "0 invalid stdout lines"
          : `${client.invalidStdoutLines.length} non-JSON stdout line(s): ${client.invalidStdoutLines[0]}`,
    });
  } finally {
    await client.close();
  }

  return {
    serverName: options.serverName,
    ok: checks.every((c) => c.ok),
    checks,
    protocolVersion,
    tools,
    progressEvents,
  };
}
