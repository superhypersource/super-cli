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

export interface MeshProbeResult {
  attempted: boolean;
  ok: boolean;
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  tools?: string[];
  serverInfo?: Record<string, unknown>;
  latencyMs?: number;
  error?: string;
}

export interface MeshNodeReport {
  name: string;
  path: string;
  role: string;
  powers: string[];
  mcpReady: boolean;
  mcpEntryPresent?: boolean;
  mcpEntryPath?: string | null;
  mcpProbe?: MeshProbeResult;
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
  probed?: boolean;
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

export interface MeshEnvelope {
  traceId: string;
  parentSpanId?: string;
  hopCount: number;
  maxHops: number;
  depth: number;
  maxDepth: number;
  deadlineMs: number;
  visitedEdges: string[];
}

export interface MeshBudgets {
  maxHops?: number;
  maxDepth?: number;
  timeoutMs?: number;
}

export interface MeshOrchestrationStep {
  node: string;
  tool: string;
  arguments?: Record<string, unknown>;
}

export interface MeshProgressEvent {
  progressToken: string | number;
  progress: number;
  total?: number;
  message?: string;
}

export interface MeshTraceSpan {
  spanId: string;
  parentSpanId?: string;
  node: string;
  tool: string;
  edge: string;
  hopIndex: number;
  depth: number;
  status: "ok" | "error" | "cancelled" | "blocked";
  startedAt: string;
  durationMs: number;
  progressEvents: MeshProgressEvent[];
  result?: unknown;
  error?: string;
}

export type MeshBudgetErrorCode =
  | "INVALID_BUDGET"
  | "MAX_HOPS_EXCEEDED"
  | "MAX_DEPTH_EXCEEDED"
  | "DEADLINE_EXCEEDED"
  | "CYCLE_DETECTED"
  | "CANCELLED"
  | "NODE_UNAVAILABLE"
  | "TOOL_EXECUTION_FAILED";

export interface MeshOrchestrationResult {
  ok: boolean;
  traceId: string;
  budgets: {
    maxHops: number;
    maxDepth: number;
    timeoutMs: number;
    deadlineMs: number;
  };
  hopCount: number;
  depth: number;
  visitedEdges: string[];
  trace: MeshTraceSpan[];
  budgetCode?: MeshBudgetErrorCode;
  error?: string;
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
  [key: string]: unknown;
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

export interface McpProgressUpdate {
  progress: number;
  total?: number;
  message?: string;
}

export interface McpLogEntry {
  level: "debug" | "info" | "notice" | "warning" | "error";
  logger?: string;
  data: unknown;
}

export interface ToolContext {
  cwd: string;
  backend: RuntimeBackend;
  signal?: AbortSignal;
  emitProgress?: (update: McpProgressUpdate) => void;
  emitLog?: (entry: McpLogEntry) => void;
  mesh?: MeshEnvelope;
  allowedBaseDir?: string;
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
