#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLI_NAME, CLI_VERSION, createRuntimeBackend } from "./core/runtime.ts";
import { CORE_TOOLS, findToolByCliCommand } from "./core/tools.ts";
import { startMcpStdioServer } from "./mcp/server.ts";
import { startUiServer } from "./ui/server.ts";
import type {
  DoctorReport,
  MeshReport,
  RuntimeBackend,
  SecretScanReport,
  ToolContext,
  ToolExecutionResult,
  VerifyReport,
} from "./types.ts";

export interface ParsedCliArgs {
  command: string;
  json: boolean;
  help: boolean;
  version: boolean;
  execute: boolean;
  strict: boolean;
  probe: boolean;
  path?: string;
  port?: number;
  sector?: string;
  query?: string;
  brand?: string;
  out?: string;
}

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  cwd: string;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    command: "help",
    json: false,
    help: false,
    version: false,
    execute: false,
    strict: false,
    probe: false,
  };

  let commandSet = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      parsed.help = true;
    } else if (token === "--version" || token === "-v") {
      parsed.version = true;
    } else if (token === "--json") {
      parsed.json = true;
    } else if (token === "--execute") {
      parsed.execute = true;
    } else if (token === "--strict") {
      parsed.strict = true;
    } else if (token === "--probe") {
      parsed.probe = true;
    } else if (token === "--sector" || token === "--query" || token === "--brand" || token === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`Flag ${token} requires a value.`);
      }
      const key = token.slice(2) as "sector" | "query" | "brand" | "out";
      parsed[key] = next;
      i += 1;
    } else if (token === "--path" || token === "-p") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`Flag ${token} requires a directory path value.`);
      }
      parsed.path = next;
      i += 1;
    } else if (token === "--port") {
      const next = argv[i + 1];
      const parsedPort = Number(next);
      if (!next || !Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
        throw new Error(`Flag ${token} requires a valid TCP port (1-65535).`);
      }
      parsed.port = parsedPort;
      i += 1;
    } else if (!token.startsWith("-") && !commandSet) {
      parsed.command = token;
      commandSet = true;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (parsed.help) parsed.command = "help";
  return parsed;
}

export function formatHelpText(): string {
  const commandLines = CORE_TOOLS.map(
    (t) => `  ${t.cliCommand.padEnd(10)} ${t.description} (MCP: ${t.name})`,
  ).join("\n");

  return [
    `${CLI_NAME} v${CLI_VERSION} — Super & Hyper Open-Source CLI + MCP server`,
    "",
    "Usage:",
    "  super <command> [options]",
    "",
    "Commands:",
    commandLines,
    "  mcp        Start the MCP stdio JSON-RPC 2.0 server",
    "  ui         Launch the Stitch-designed Mission Control & MCP Inspector web UI",
    "",
    "Options:",
    "  --path, -p <dir>   Target directory for doctor/scan/ui/mesh/forge",
    "  --port <port>      Port for `ui` web server (default: 4173)",
    "  --sector <name>    Sector blueprint for `forge` (retail|healthcare|realestate|coaching|enterprise)",
    "  --query <text>     GitHub search query override for `forge`",
    "  --brand <name>     White-label brand name for `forge`",
    "  --out <dir>        Output directory for `forge`",
    "  --execute          Run live gh search/fork and devstack-box generation in `forge`",
    "  --strict           Require multi-node MCP mesh validation in `mesh`",
    "  --probe            Perform live stdio MCP 2025-03-26 handshakes in `mesh`",
    "  --json             Emit structured JSON output",
    "  --version, -v      Print version",
    "  --help, -h         Show this help message",
  ].join("\n");
}

export interface RunCliOptions {
  createBackend?: () => RuntimeBackend;
  findTool?: typeof findToolByCliCommand;
}

function extractErrorDetails(err: unknown): { message: string; code?: string } {
  if (err instanceof Error) {
    const code =
      typeof (err as NodeJS.ErrnoException).code === "string"
        ? (err as NodeJS.ErrnoException).code
        : undefined;
    return code ? { message: err.message, code } : { message: err.message };
  }
  return { message: String(err) };
}

function writeCliRuntimeError(
  io: CliIo,
  command: string,
  err: unknown,
  asJson: boolean,
): number {
  const { message, code } = extractErrorDetails(err);
  if (asJson && command !== "mcp") {
    io.stdout(
      JSON.stringify(
        {
          ok: false,
          command,
          summary: message,
          error: message,
          ...(code ? { code } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    const codePrefix = code ? `[${code}] ` : "";
    io.stderr(`Error: (${command}) ${codePrefix}${message}`);
  }
  return 1;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDoctorReport(data: unknown): data is DoctorReport {
  return isObjectRecord(data) && Array.isArray(data.checks);
}

function isSecretScanReport(data: unknown): data is SecretScanReport {
  return isObjectRecord(data) && Array.isArray(data.findings) && typeof data.filesScanned === "number";
}

function isMeshReport(data: unknown): data is MeshReport {
  return isObjectRecord(data) && Array.isArray(data.nodes) && Array.isArray(data.nextActions);
}

function isVerifyReport(data: unknown): data is VerifyReport {
  return (
    isObjectRecord(data) &&
    isDoctorReport(data.doctor) &&
    isSecretScanReport(data.secretScan) &&
    isMeshReport(data.mesh)
  );
}

function formatDoctorLines(report: DoctorReport): string[] {
  const lines: string[] = [];
  for (const check of report.checks) {
    const badge = check.ok ? "PASS" : "FAIL";
    lines.push(`  [${badge}] ${check.name} (${check.detail})`);
    if (!check.ok && check.remediation) {
      lines.push(`         Fix: ${check.remediation}`);
    }
  }
  return lines;
}

function formatSecretScanLines(report: SecretScanReport, includePassRow: boolean): string[] {
  if (report.findings.length === 0) {
    return includePassRow
      ? [`  [PASS] 0 findings (${report.filesScanned} files scanned)`]
      : [];
  }

  const lines = report.findings.map(
    (finding) => `  [FINDING] ${finding.file}:${finding.line} [${finding.rule}] ${finding.preview}`,
  );
  lines.push("  Fix: Remove or rotate flagged secrets and exclude sensitive files via .gitignore.");
  return lines;
}

function formatMeshLines(report: MeshReport): string[] {
  const lines: string[] = [];
  if (report.nodes.length === 0) {
    lines.push(`  No nodes discovered in ${report.orgRoot}`);
  } else {
    for (const node of report.nodes) {
      const badge = node.mcpReady && node.manifestoReady ? "READY" : "WARN";
      const mcpStatus = node.mcpReady ? "ready" : "missing";
      const manifestoStatus = node.manifestoReady ? "ready" : "incomplete";
      lines.push(`  [${badge}] ${node.name} — MCP: ${mcpStatus}, Manifesto: ${manifestoStatus}`);
    }
  }

  if (report.nextActions.length > 0) {
    lines.push("  Next actions:");
    for (const action of report.nextActions) {
      lines.push(`    - ${action}`);
    }
  }

  return lines;
}

export function formatCliResult(toolName: string, result: ToolExecutionResult): string {
  if (toolName === "super_doctor" && isDoctorReport(result.data)) {
    const lines = [result.summary, ...formatDoctorLines(result.data)];
    return lines.join("\n");
  }

  if (toolName === "super_secret_scan" && isSecretScanReport(result.data)) {
    const lines = [result.summary, ...formatSecretScanLines(result.data, false)];
    return lines.join("\n");
  }

  if (toolName === "super_mesh" && isMeshReport(result.data)) {
    const lines = [result.summary, ...formatMeshLines(result.data)];
    return lines.join("\n");
  }

  if (toolName === "super_verify" && isVerifyReport(result.data)) {
    const lines = [
      result.summary,
      "",
      "Doctor:",
      ...formatDoctorLines(result.data.doctor),
      "",
      "Secret Scan:",
      ...formatSecretScanLines(result.data.secretScan, true),
      "",
      "Neural Mesh:",
      ...formatMeshLines(result.data.mesh),
    ];
    return lines.join("\n");
  }

  return result.summary;
}

export async function runCli(
  argv: string[],
  io: CliIo,
  options: RunCliOptions = {},
): Promise<number> {
  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }

  if (args.version) {
    io.stdout(`${CLI_NAME} v${CLI_VERSION}`);
    return 0;
  }

  if (args.command === "help") {
    io.stdout(formatHelpText());
    return 0;
  }

  const ctx: ToolContext = {
    cwd: args.path ? args.path : io.cwd,
    backend: (options.createBackend ?? createRuntimeBackend)(),
  };

  if (args.command === "mcp") {
    try {
      await startMcpStdioServer(ctx);
      return 0;
    } catch (err) {
      return writeCliRuntimeError(io, "mcp", err, false);
    }
  }

  if (args.command === "ui") {
    try {
      const port = args.port ?? 4173;
      const server = await startUiServer(ctx, port);
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : port;
      io.stdout(`Super CLI Mission Control running at http://127.0.0.1:${boundPort}`);
      await new Promise<void>((resolve) => {
        const close = () => {
          server.close(() => resolve());
        };
        process.once("SIGINT", close);
        process.once("SIGTERM", close);
      });
      return 0;
    } catch (err) {
      return writeCliRuntimeError(io, "ui", err, args.json);
    }
  }

  const tool = (options.findTool ?? findToolByCliCommand)(args.command);
  if (!tool) {
    io.stderr(`Unknown command: ${args.command}. Run with --help for usage.`);
    return 2;
  }

  const toolArgs: Record<string, unknown> = {};
  if (args.path) toolArgs.path = args.path;
  if (args.sector) toolArgs.sector = args.sector;
  if (args.query) toolArgs.query = args.query;
  if (args.brand) toolArgs.brand = args.brand;
  if (args.out) toolArgs.out = args.out;
  if (args.execute) toolArgs.execute = true;
  if (args.strict) toolArgs.strict = true;
  if (args.probe) toolArgs.probe = true;

  try {
    const result = await tool.execute(toolArgs, ctx);

    if (args.json) {
      io.stdout(JSON.stringify(result, null, 2));
    } else {
      io.stdout(formatCliResult(tool.name, result));
    }

    return result.ok ? 0 : 1;
  } catch (err) {
    return writeCliRuntimeError(io, args.command, err, args.json);
  }
}

function isMainModule(): boolean {
  if (typeof process.argv[1] !== "string" || process.argv[1].length === 0) {
    return false;
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const exitCode = await runCli(process.argv.slice(2), {
      stdout: (line) => process.stdout.write(`${line}\n`),
      stderr: (line) => process.stderr.write(`${line}\n`),
      cwd: process.cwd(),
    });
    process.exitCode = exitCode;
  } catch (err) {
    const { message, code } = extractErrorDetails(err);
    const codePrefix = code ? `[${code}] ` : "";
    process.stderr.write(`Error (cli): ${codePrefix}${message}\n`);
    process.exitCode = 1;
  }
}
