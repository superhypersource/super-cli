/**
 * Shared types across the CLI, MCP server, and runtime backend seam.
 */

export type RuntimeBackendId = "phase1-ts" | "phase2-rust";

export interface RuntimeInfo {
  name: string;
  version: string;
  backend: RuntimeBackendId;
  nodeVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  cwd: string;
}

export interface SecretFinding {
  file: string;
  line: number;
  rule: string;
  preview: string;
}

export interface SecretScanReport {
  targetDir: string;
  backend: RuntimeBackendId;
  filesScanned: number;
  findings: SecretFinding[];
  passed: boolean;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  remediation?: string;
}

export interface DoctorReport {
  targetDir: string;
  backend: RuntimeBackendId;
  checks: DoctorCheck[];
  healthy: boolean;
}

export interface MeshNodeReport {
  name: string;
  path: string;
  role: string;
  powers: string[];
  mcpReady: boolean;
  manifestoReady: boolean;
  checks: {
    agents: boolean;
    license: boolean;
    gitignore: boolean;
    design: boolean;
  };
}

export interface MeshReport {
  orgRoot: string;
  mode: "standalone" | "multi-node";
  strict: boolean;
  nodeCount: number;
  mcpReadyCount: number;
  manifestoReadyCount: number;
  nodes: MeshNodeReport[];
  nextActions: string[];
}

export interface VerifyReport {
  targetDir: string;
  doctor: DoctorReport;
  secretScan: SecretScanReport;
  mesh: MeshReport;
}

export interface RuntimeBackend {
  readonly id: RuntimeBackendId;
  getInfo(cwd: string): RuntimeInfo;
  scanSecrets(targetDir: string): Promise<SecretScanReport>;
}

export interface ToolJsonSchema {
  type: "object";
  properties: Record<string, { type: string; description: string; enum?: readonly string[] }>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolContext {
  cwd: string;
  backend: RuntimeBackend;
  allowParentOrgDiscovery?: boolean;
  allowedBaseDir?: string;
  commandRunner?: (
    cmd: string,
    args: string[],
    cwd?: string,
  ) => Promise<{ stdout: string; stderr: string }>;
}

export interface ToolExecutionResult {
  ok: boolean;
  summary: string;
  data: unknown;
}

export interface CoreToolDefinition {
  name: string;
  cliCommand: string;
  description: string;
  inputSchema: ToolJsonSchema;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolExecutionResult>;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
}
