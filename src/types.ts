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

export interface SecretScanOptions {
  maxDepth?: number;
  maxFiles?: number;
  maxFileBytes?: number;
}

export interface SecretScanLimits {
  maxDepth: number;
  maxFiles: number;
  maxFileBytes: number;
}

export interface SecretScanSkippedByReason {
  maxDepth: number;
  maxFiles: number;
  maxFileBytes: number;
  symlinkLoop: number;
  unreadable: number;
}

export interface SecretScanReport {
  targetDir: string;
  backend: RuntimeBackendId;
  filesScanned: number;
  findings: SecretFinding[];
  passed: boolean;
  limits: SecretScanLimits;
  truncated: boolean;
  skippedFiles: number;
  skippedByReason: SecretScanSkippedByReason;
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

export interface ReaFinding {
  id: string;
  source: string;
  severity: "error" | "warning";
  message: string;
  fixable?: boolean;
  remediation?: string;
}

export interface ReaEngineerAction {
  findingId: string;
  action: string;
  applied: boolean;
  reversible: boolean;
  detail: string;
}

export interface ReaIterationTrace {
  iteration: number;
  startedAt: string;
  durationMs: number;
  research: {
    findingCount: number;
    findings: ReaFinding[];
    nextActions: string[];
  };
  engineer: {
    attempted: boolean;
    actions: ReaEngineerAction[];
  };
  audit: {
    passed: boolean;
    remainingFindings: number;
    findingSignature: string;
  };
}

export type ReaStopReason =
  | "passed"
  | "max_iterations"
  | "timeout"
  | "no_progress"
  | "no_remediation_available";

export interface ReaLoopReport<TAudit = unknown> {
  passed: boolean;
  iterationsRun: number;
  maxIterations: number;
  timeoutMs: number;
  elapsedMs: number;
  stopReason: ReaStopReason;
  trace: ReaIterationTrace[];
  finalAudit: TAudit;
}

export interface VerifyReport {
  targetDir: string;
  doctor: DoctorReport;
  secretScan: SecretScanReport;
  mesh: MeshReport;
  rea?: ReaLoopReport<unknown>;
}

export interface RuntimeBackend {
  readonly id: RuntimeBackendId;
  getInfo(cwd: string): RuntimeInfo;
  scanSecrets(targetDir: string, options?: SecretScanOptions): Promise<SecretScanReport>;
}

export interface ToolJsonSchemaProperty {
  type: string;
  description: string;
  minimum?: number;
  maximum?: number;
  enum?: readonly (string | number | boolean)[];
}

export interface ToolJsonSchema {
  type: "object";
  properties: Record<string, ToolJsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface CommandRunnerOptions {
  cwd?: string;
  timeoutMs?: number;
  maxBuffer?: number;
  signal?: AbortSignal;
}

export interface ToolContext {
  cwd: string;
  backend: RuntimeBackend;
  commandRunner?: (
    cmd: string,
    args: string[],
    cwdOrOptions?: string | CommandRunnerOptions,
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
