import { readFileSync } from "node:fs";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS } from "../core/tools.ts";
export type MissionControlMode = "live" | "demo";

export interface RenderMissionControlOptions {
  mode?: MissionControlMode;
  csrfToken?: string;
}

const SYNCED_TOKENS_CSS = readFileSync(
  new URL("../../design/tokens.css", import.meta.url),
  "utf8"
);

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function serializeForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function buildDemoRuntimeScript(cliName: string, cliVersion: string): string {
  const demoTools = CORE_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));

  return `
    const DEMO_TOOLS = ${serializeForScript(demoTools)};
    const DEMO_RESOURCES = [
      {
        uri: 'super://runtime',
        name: 'Runtime Info',
        description: 'Simulated super-cli runtime and Phase 2 Rust seam status (static demo)',
        mimeType: 'application/json'
      }
    ];

    function simulateDemoTool(tool, args) {
      const safeArgs = args && typeof args === 'object' ? args : {};
      const ws = (typeof safeArgs.path === 'string' && safeArgs.path.trim()) || getWorkspace() || 'superhypersource/super-cli';
      if (tool === 'super_status') {
        return {
          ok: true,
          summary: '${cliName} v${cliVersion} (pages-demo) on Node v22.x (static)',
          data: {
            name: '${cliName}',
            version: '${cliVersion}',
            backend: 'pages-demo',
            nodeVersion: 'v22.x (static)',
            platform: 'web',
            arch: 'wasm',
            cwd: ws
          }
        };
      }
      if (tool === 'super_doctor') {
        return {
          ok: true,
          summary: 'Doctor: 4/4 Manifesto checks passed in ' + ws,
          data: {
            targetDir: ws,
            backend: 'pages-demo',
            checks: [
              { name: 'AGENTS.md', ok: true, detail: 'present' },
              { name: 'LICENSE', ok: true, detail: 'present' },
              { name: '.gitignore', ok: true, detail: 'present' },
              { name: 'design', ok: true, detail: 'present' }
            ],
            healthy: true
          }
        };
      }
      if (tool === 'super_secret_scan') {
        return {
          ok: true,
          summary: 'Secret scan passed (20 files scanned, 0 findings)',
          data: {
            targetDir: ws,
            backend: 'pages-demo',
            filesScanned: 20,
            findings: [],
            passed: true
          }
        };
      }
      if (tool === 'super_mesh') {
        const strict = Boolean(safeArgs.strict);
        return {
          ok: true,
          summary: 'Neural Mesh [multi-node]: 4 nodes discovered in ' + ws + ' (4 MCP/bridge-ready, 4 Manifesto-ready)',
          data: {
            orgRoot: ws,
            mode: 'multi-node',
            strict: strict || true,
            nodeCount: 4,
            mcpReadyCount: 4,
            manifestoReadyCount: 4,
            nodes: [
              { name: 'super-cli', mcpReady: true, manifestoReady: true },
              { name: 'hypergit', mcpReady: true, manifestoReady: true },
              { name: 'repostitch', mcpReady: true, manifestoReady: true },
              { name: 'devstack-box', mcpReady: true, manifestoReady: true }
            ],
            nextActions: []
          }
        };
      }
      if (tool === 'super_verify') {
        const doctor = simulateDemoTool('super_doctor', { path: ws });
        const scan = simulateDemoTool('super_secret_scan', { path: ws });
        const mesh = simulateDemoTool('super_mesh', { path: safeArgs.orgRoot || ws });
        return {
          ok: true,
          summary: 'Verify PASSED: ' + doctor.summary + ' | ' + scan.summary + ' | ' + mesh.summary,
          data: {
            targetDir: ws,
            doctor: doctor.data,
            secretScan: scan.data,
            mesh: mesh.data
          }
        };
      }
      if (tool === 'super_forge') {
        const sector = (typeof safeArgs.sector === 'string' && safeArgs.sector.trim()) || 'retail';
        const brand = (typeof safeArgs.brand === 'string' && safeArgs.brand.trim()) || 'SuperBrand';
        const out = (typeof safeArgs.out === 'string' && safeArgs.out.trim()) || './dist-forge';
        const execute = Boolean(safeArgs.execute);
        return {
          ok: true,
          summary: 'Forge [' + (execute ? 'execute' : 'dry-run') + '] (' + sector + ') -> Verify PASSED',
          data: {
            mode: execute ? 'execute' : 'dry-run',
            sector: { id: sector },
            brand,
            outDir: out,
            query: safeArgs.query || ('topic:' + sector + ' license:mit'),
            backend: 'pages-demo',
            stages: {
              discover: { executed: execute, candidates: 3 },
              assemble: { executed: execute, brand },
              containerize: { executed: execute, outputDir: out },
              verify: { ok: true }
            }
          }
        };
      }
      if (tool === 'super_mesh_run') {
        const steps = Array.isArray(safeArgs.steps) && safeArgs.steps.length > 0
          ? safeArgs.steps
          : [{ node: 'super-cli', tool: 'super_status', arguments: {} }];
        return {
          ok: true,
          summary: 'Mesh run completed ' + steps.length + ' hop(s) in demo mode',
          data: {
            ok: true,
            traceId: 'demo-trace-' + Date.now(),
            hopCount: steps.length,
            depth: 1,
            visitedEdges: steps.map((s) => (s.node || 'super-cli') + ':' + (s.tool || 'super_status')),
            trace: steps.map((s, idx) => ({
              spanId: 'span-' + (idx + 1),
              node: s.node || 'super-cli',
              tool: s.tool || 'super_status',
              status: 'ok',
              hopIndex: idx + 1,
              durationMs: 12
            }))
          }
        };
      }
      return {
        ok: false,
        summary: 'Unknown demo tool: ' + tool,
        data: { tool, args: safeArgs }
      };
    }

    const DEMO_LOG_LEVEL_SEVERITY = {
      debug: 0,
      info: 1,
      notice: 2,
      warning: 3,
      error: 4,
      critical: 5,
      alert: 6,
      emergency: 7
    };
    let demoLogLevel = 'debug';

    function shouldEmitDemoLog(level) {
      const entryRank = Object.prototype.hasOwnProperty.call(DEMO_LOG_LEVEL_SEVERITY, level)
        ? DEMO_LOG_LEVEL_SEVERITY[level]
        : 1;
      const minRank = Object.prototype.hasOwnProperty.call(DEMO_LOG_LEVEL_SEVERITY, demoLogLevel)
        ? DEMO_LOG_LEVEL_SEVERITY[demoLogLevel]
        : 0;
      return entryRank >= minRank;
    }

    async function simulateDemoMcp(payload, options) {
      const id = payload && Object.prototype.hasOwnProperty.call(payload, 'id') ? payload.id : null;
      const method = payload && payload.method;
      const params = (payload && payload.params) || {};
      const onNotification = options && typeof options.onNotification === 'function' ? options.onNotification : null;

      if (!payload || payload.jsonrpc !== '2.0' || typeof method !== 'string') {
        return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } };
      }
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {}, logging: {} },
            serverInfo: { name: '${cliName}', version: '${cliVersion}' }
          }
        };
      }
      if (method === 'logging/setLevel') {
        const level = params.level;
        if (typeof level !== 'string' || !Object.prototype.hasOwnProperty.call(DEMO_LOG_LEVEL_SEVERITY, level)) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unsupported log level: ' + String(level) } };
        }
        demoLogLevel = level;
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: DEMO_TOOLS } };
      }
      if (method === 'tools/call') {
        const toolName = params.name;
        const found = DEMO_TOOLS.find((t) => t.name === toolName);
        if (!found) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown or missing tool name: ' + String(toolName) } };
        }
        const progressToken = params._meta && params._meta.progressToken;
        if (onNotification) {
          if (progressToken !== undefined) {
            onNotification({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { progressToken, progress: 0, total: 2, message: 'Starting ' + toolName }
            });
          }
          if (shouldEmitDemoLog('info')) {
            onNotification({
              jsonrpc: '2.0',
              method: 'notifications/message',
              params: {
                level: 'info',
                logger: '${cliName}.demo',
                data: { event: 'tool_start', tool: toolName }
              }
            });
          }
        }
        const toolResult = simulateDemoTool(toolName, params.arguments || {});
        if (onNotification) {
          if (progressToken !== undefined) {
            onNotification({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { progressToken, progress: 2, total: 2, message: 'Completed ' + toolName }
            });
          }
          if (shouldEmitDemoLog('debug')) {
            onNotification({
              jsonrpc: '2.0',
              method: 'notifications/message',
              params: {
                level: 'debug',
                logger: '${cliName}.demo',
                data: { event: 'tool_complete', tool: toolName, ok: toolResult.ok }
              }
            });
          }
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(toolResult, null, 2) }],
            isError: !toolResult.ok
          }
        };
      }
      if (method === 'resources/list') {
        return { jsonrpc: '2.0', id, result: { resources: DEMO_RESOURCES } };
      }
      if (method === 'resources/read') {
        if (params.uri !== 'super://runtime') {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown resource URI: ' + String(params.uri) } };
        }
        const runtimeInfo = simulateDemoTool('super_status', {}).data;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: 'super://runtime',
                mimeType: 'application/json',
                text: JSON.stringify(runtimeInfo, null, 2)
              }
            ]
          }
        };
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } };
    }
  `;
}

/**
 * Renders the Stitch-designed Obsidian Precision Mission Control & MCP Inspector HTML.
 */
export function renderMissionControlHtml(
  defaultWorkspace: string,
  options?: RenderMissionControlOptions,
): string {
  const mode: MissionControlMode = options?.mode === "demo" ? "demo" : "live";
  const isDemo = mode === "demo";
  const safeWorkspace = escapeHtml(defaultWorkspace);
  const safeTitle = escapeHtml(`${CLI_NAME} v${CLI_VERSION}`);
  const safeCsrfToken = escapeHtml(options?.csrfToken ?? "");
  const demoScriptBlock = isDemo ? buildDemoRuntimeScript(CLI_NAME, CLI_VERSION) : "";

  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="super-csrf-token" content="${safeCsrfToken}" />
  <title>${safeTitle} — Mission Control &amp; MCP Inspector</title>
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#10b981" />
  <meta name="description" content="Super CLI Mission Control &amp; MCP JSON-RPC 2.0 Inspector for superhypersource/super-cli." />
  <link rel="canonical" href="https://superhypersource.github.io/super-cli/" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${safeTitle} — Mission Control &amp; MCP Inspector" />
  <meta property="og:description" content="Inspect runtime status, Manifesto doctor checks, secret scans, and live MCP JSON-RPC 2.0 calls." />
  <meta property="og:url" content="https://superhypersource.github.io/super-cli/" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230c1017'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-family='monospace' font-weight='700' font-size='14' fill='%2310b981'%3ES%3E_%3C/text%3E%3C/svg%3E" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
  <style>
${SYNCED_TOKENS_CSS}

    *, *::before, *::after { box-sizing: border-box; }

    html, body {
      margin: 0;
      padding: 0;
      min-height: 100vh;
      background: var(--bg-void);
      color: var(--text);
      font-family: var(--font-sans);
      font-size: 13px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }

    button, input, select, textarea {
      font-family: inherit;
      color: inherit;
    }

    button {
      cursor: pointer;
      border: none;
      background: none;
    }

    .mono {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
    }

    .hidden {
      display: none !important;
    }

    /* Top Navigation Bar */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      background: rgba(12, 16, 23, 0.9);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      padding: 8px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .monogram {
      width: 28px;
      height: 28px;
      border-radius: 6px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--emerald);
      font-family: var(--font-mono);
      font-weight: 700;
      font-size: 12px;
      box-shadow: 0 0 12px rgba(16, 185, 129, 0.18);
    }

    .brand-title {
      font-weight: 600;
      font-size: 15px;
      letter-spacing: -0.02em;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 8px;
      border-radius: 5px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
    }

    .pill-emerald {
      background: var(--emerald-soft);
      border-color: rgba(16, 185, 129, 0.35);
      color: var(--emerald);
    }

    .pill-cyan {
      background: var(--cyan-soft);
      border-color: rgba(34, 211, 238, 0.35);
      color: var(--cyan);
    }

    .pill-amber {
      background: var(--amber-soft);
      border-color: rgba(245, 158, 11, 0.45);
      color: var(--amber);
    }

    .pill-rose {
      background: var(--rose-soft);
      border-color: rgba(251, 113, 133, 0.4);
      color: var(--rose);
    }

    .dot-pulse {
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      background: var(--emerald);
      box-shadow: 0 0 8px rgba(16, 185, 129, 0.8);
    }

    .dot-amber {
      background: var(--amber);
      box-shadow: 0 0 8px rgba(245, 158, 11, 0.8);
    }

    .dot-rose {
      background: var(--rose);
      box-shadow: 0 0 8px rgba(251, 113, 133, 0.8);
    }

    .workspace-wrap {
      flex: 1;
      min-width: 220px;
      max-width: 480px;
      display: flex;
      align-items: center;
      position: relative;
    }

    .workspace-input {
      width: 100%;
      height: 32px;
      padding: 0 10px 0 30px;
      border-radius: 6px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 12px;
      outline: none;
      transition: border-color 0.15s ease;
    }

    .workspace-input:focus {
      border-color: var(--emerald);
    }

    .workspace-icon {
      position: absolute;
      left: 9px;
      color: var(--text-muted);
      pointer-events: none;
    }

    .topbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .btn-primary {
      height: 32px;
      padding: 0 12px;
      border-radius: 6px;
      background: var(--emerald);
      color: #06080c;
      font-weight: 600;
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: filter 0.15s ease;
      white-space: nowrap;
    }

    .btn-primary:hover {
      filter: brightness(1.08);
    }

    .btn-primary:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .btn-secondary {
      height: 28px;
      padding: 0 9px;
      border-radius: 5px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      color: var(--text-secondary);
      font-size: 11.5px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: border-color 0.15s ease, color 0.15s ease;
      white-space: nowrap;
    }

    .btn-secondary:hover, .btn-secondary.active {
      border-color: var(--cyan);
      color: var(--text);
    }

    /* Main Grid */
    .main {
      max-width: 1560px;
      margin: 0 auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .bento-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
    }

    .card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border);
      gap: 8px;
    }

    .card-title {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 14px;
      font-weight: 600;
    }

    .metric-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .metric-tile {
      background: var(--bg-void);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 8px 10px;
      min-width: 0;
    }

    .metric-label {
      font-size: 11px;
      color: var(--text-secondary);
      margin-bottom: 2px;
    }

    .metric-val {
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .check-list {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg-void);
      overflow: hidden;
    }

    .check-row {
      min-height: 32px;
      padding: 4px 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-bottom: 1px solid var(--border);
    }

    .check-row:last-child {
      border-bottom: none;
    }

    .check-row:hover {
      background: var(--bg-elevated);
    }

    .scan-banner {
      border-radius: 6px;
      padding: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border: 1px solid rgba(16, 185, 129, 0.35);
      background: var(--emerald-soft);
    }

    .scan-banner.flagged {
      border-color: rgba(251, 113, 133, 0.45);
      background: var(--rose-soft);
    }

    /* Split Console */
    .console-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
      gap: 12px;
      min-height: 480px;
    }

    .console-panel {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 8px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      min-width: 0;
    }

    .console-bar {
      min-height: 40px;
      padding: 6px 12px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .inspector-subbar {
      padding: 8px 12px;
      background: rgba(19, 26, 36, 0.6);
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .seg-group {
      display: inline-flex;
      flex-wrap: wrap;
      background: var(--bg-void);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 2px;
      gap: 2px;
    }

    .seg-btn {
      padding: 3px 8px;
      border-radius: 4px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--text-secondary);
      white-space: nowrap;
    }

    .seg-btn:hover {
      color: var(--text);
    }

    .seg-btn.active {
      background: var(--bg-elevated);
      color: var(--emerald);
    }

    .terminal-box {
      flex: 1;
      max-height: 580px;
      background: var(--bg-void);
      padding: 12px;
      overflow: auto;
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .pre-out {
      margin: 0;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--text);
    }

    .inspector-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }

    .mcp-split {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      background: var(--bg-void);
      min-height: 360px;
    }

    .mcp-pane {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
      max-height: 580px;
      overflow: auto;
    }

    .mcp-pane + .mcp-pane {
      border-left: 1px solid var(--border);
    }

    .pane-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      color: var(--text-secondary);
      letter-spacing: 0.03em;
    }

    .tool-meta {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .tool-meta-name {
      font-family: var(--font-mono);
      font-size: 12.5px;
      font-weight: 600;
      color: var(--cyan);
    }

    .tool-meta-desc {
      font-size: 12px;
      color: var(--text-secondary);
    }

    /* Schema-driven Form */
    .schema-form {
      display: flex;
      flex-direction: column;
      gap: 10px;
      flex: 1;
    }

    .form-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .form-label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }

    .form-label {
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 500;
      color: var(--text);
    }

    .required-mark {
      color: var(--rose);
      margin-left: 3px;
      font-weight: 700;
    }

    .form-type-tag {
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--text-muted);
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 1px 5px;
    }

    .form-input {
      width: 100%;
      height: 32px;
      padding: 0 10px;
      border-radius: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 12px;
      outline: none;
      transition: border-color 0.15s ease;
    }

    .form-input:focus {
      border-color: var(--emerald);
    }

    .form-desc {
      font-size: 11px;
      color: var(--text-secondary);
      line-height: 1.4;
    }

    .form-check-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      cursor: pointer;
    }

    .form-check-row:hover {
      border-color: var(--cyan);
    }

    .form-check-row input[type="checkbox"] {
      margin-top: 2px;
      accent-color: var(--emerald);
      width: 14px;
      height: 14px;
      cursor: pointer;
    }

    .empty-note {
      padding: 12px;
      border-radius: 6px;
      border: 1px dashed var(--border);
      color: var(--text-secondary);
      font-size: 12px;
      text-align: center;
    }

    .raw-wrap {
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
      min-height: 0;
    }

    .mcp-editor {
      flex: 1;
      min-height: 240px;
      width: 100%;
      resize: none;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 10px;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.5;
      outline: none;
    }

    .mcp-editor:focus {
      border-color: var(--emerald);
    }

    .mcp-select {
      height: 28px;
      padding: 0 8px;
      border-radius: 5px;
      background: var(--bg-void);
      border: 1px solid var(--border);
      color: var(--cyan);
      font-family: var(--font-mono);
      font-size: 12px;
      outline: none;
      max-width: 220px;
    }

    /* ToolCallErrorPanel-inspired explicit error banner */
    .error-panel {
      border-radius: 6px;
      border: 1px solid rgba(251, 113, 133, 0.5);
      background: var(--rose-soft);
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .error-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .error-panel-title {
      font-weight: 600;
      font-size: 12.5px;
      color: var(--rose);
    }

    .error-panel-body {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--text);
      white-space: pre-wrap;
      word-break: break-word;
    }

    /* Resources List */
    .resource-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .resource-item {
      width: 100%;
      text-align: left;
      padding: 10px;
      border-radius: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 4px;
      transition: border-color 0.15s ease, background 0.15s ease;
    }

    .resource-item:hover, .resource-item.active {
      border-color: var(--cyan);
      background: var(--bg-elevated);
    }

    .resource-item-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .resource-uri {
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 600;
      color: var(--emerald);
    }

    /* Live Progress Strip & Inspector Tabs (History / Logs / Protocol) */
    .progress-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 6px;
      background: var(--cyan-soft);
      border: 1px solid rgba(34, 211, 238, 0.35);
      color: var(--cyan);
      font-family: var(--font-mono);
      font-size: 11px;
    }

    .btn-mini {
      height: 24px;
      padding: 0 8px;
      border-radius: 5px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 11px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
      transition: border-color 0.15s ease, color 0.15s ease;
    }

    .btn-mini:hover {
      border-color: var(--cyan);
      color: var(--text);
    }

    .history-list, .stream-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 360px;
      overflow-y: auto;
    }

    .history-item {
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 6px;
      transition: border-color 0.15s ease, background 0.15s ease;
      cursor: pointer;
    }

    .history-item:hover, .history-item.active {
      border-color: var(--cyan);
      background: var(--bg-elevated);
    }

    .history-item-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    .history-item-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-muted);
    }

    .history-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .diff-view {
      flex: 1;
      min-height: 240px;
      max-height: 360px;
      overflow: auto;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 8px 0;
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.5;
    }

    .diff-line {
      padding: 0 10px;
      white-space: pre;
    }

    .diff-add {
      background: rgba(16, 185, 129, 0.14);
      color: var(--emerald);
    }

    .diff-del {
      background: rgba(251, 113, 133, 0.14);
      color: var(--rose);
    }

    .diff-ctx {
      color: var(--text-secondary);
    }

    .log-row, .proto-row {
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .log-head, .proto-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-family: var(--font-mono);
      font-size: 11px;
    }

    .log-body, .proto-body {
      margin: 0;
      font-family: var(--font-mono);
      font-size: 11px;
      line-height: 1.45;
      color: var(--text);
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 140px;
      overflow: auto;
    }

    .stream-pane {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
      min-width: 0;
    }

    @media (max-width: 1120px) {
      .bento-grid, .console-grid, .mcp-split {
        grid-template-columns: 1fr;
      }
      .mcp-pane + .mcp-pane {
        border-left: none;
        border-top: 1px solid var(--border);
      }
    }
  </style>
</head>
<body data-mission-control-mode="${mode}">
  <header class="topbar">
    <div class="brand">
      <span class="monogram">S&gt;_</span>
      <span class="brand-title">Super CLI</span>
      <span class="pill">v${CLI_VERSION}</span>
      ${
        isDemo
          ? `<span id="demo-mode-badge" class="pill pill-amber">DEMO MODE</span>
      <span id="mcp-status-pill" class="pill pill-amber">
        <span class="dot-pulse dot-amber"></span>
        MCP: simulated demo
      </span>`
          : `<span id="mcp-status-pill" class="pill pill-emerald">
        <span class="dot-pulse"></span>
        MCP: connecting…
      </span>`
      }
    </div>

    <div class="workspace-wrap">
      <svg class="workspace-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
      </svg>
      <input id="workspace-path" class="workspace-input" type="text" aria-label="Workspace path" value="${safeWorkspace}" />
    </div>

    <div class="topbar-actions">
      <a href="https://github.com/superhypersource/super-cli" target="_blank" rel="noreferrer" class="pill" style="text-decoration:none;">GitHub</a>
      <span id="backend-pill" class="pill pill-cyan">${isDemo ? "pages-demo" : "phase1-ts"}</span>
      <button id="run-all-btn" type="button" class="btn-primary">
        <span>▶</span>
        <span>Run All Checks</span>
      </button>
    </div>
  </header>

  <main class="main">
    <section class="bento-grid">
      <article class="card">
        <div class="card-head">
          <span class="card-title">Runtime Status</span>
          <span class="pill pill-cyan">super_status</span>
        </div>
        <div class="metric-grid">
          <div class="metric-tile">
            <div class="metric-label">Node Version</div>
            <div id="stat-node" class="metric-val">—</div>
          </div>
          <div class="metric-tile">
            <div class="metric-label">Platform</div>
            <div id="stat-platform" class="metric-val">—</div>
          </div>
          <div class="metric-tile">
            <div class="metric-label">Active Backend</div>
            <div id="stat-backend" class="metric-val" style="color: var(--emerald)">—</div>
          </div>
          <div class="metric-tile">
            <div class="metric-label">Tool Parity</div>
            <div id="stat-parity" class="metric-val" style="color: var(--emerald)">Loading…</div>
          </div>
        </div>
      </article>

      <article class="card">
        <div class="card-head">
          <span class="card-title">Manifesto Doctor</span>
          <span id="doctor-badge" class="pill pill-emerald">Checking…</span>
        </div>
        <div id="doctor-list" class="check-list"></div>
      </article>

      <article class="card">
        <div class="card-head">
          <span class="card-title">Secret Scanner</span>
          <span class="pill pill-cyan">super_secret_scan</span>
        </div>
        <div class="metric-grid">
          <div class="metric-tile">
            <div class="metric-label">Files Scanned</div>
            <div id="scan-files" class="metric-val">—</div>
          </div>
          <div class="metric-tile">
            <div class="metric-label">Findings</div>
            <div id="scan-findings-count" class="metric-val">—</div>
          </div>
        </div>
        <div id="scan-banner" class="scan-banner">
          <div>
            <div id="scan-status-title" style="font-weight: 600; font-size: 13px;">Ready</div>
            <div id="scan-status-sub" style="font-size: 11px; color: var(--text-secondary);">Run scan to inspect directory</div>
          </div>
          <span id="scan-pill" class="pill pill-emerald">CLEAN</span>
        </div>
      </article>
    </section>

    <section class="console-grid">
      <div class="console-panel">
        <div class="console-bar">
          <span style="font-weight: 600;">CLI Command Runner</span>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <div id="cli-cmd-tabs" class="seg-group" role="tablist" aria-label="CLI commands"></div>
            <button id="json-toggle" type="button" class="btn-secondary mono">--json</button>
          </div>
        </div>
        <div class="terminal-box">
          <div id="cli-error-panel" class="error-panel hidden" role="alert">
            <div class="error-panel-head">
              <span id="cli-error-title" class="error-panel-title">CLI Request Error</span>
              <span id="cli-error-code" class="pill pill-rose">ERROR</span>
            </div>
            <div id="cli-error-message" class="error-panel-body"></div>
          </div>
          <pre id="cli-output" class="pre-out">Discovering tools via MCP…</pre>
        </div>
      </div>

      <div class="console-panel">
        <div class="console-bar" style="flex-wrap: wrap; gap: 8px;">
          <span style="font-weight: 600;">MCP JSON-RPC 2.0 Inspector</span>
          <div class="seg-group" role="tablist" aria-label="Inspector sections" style="flex-wrap: wrap;">
            <button id="inspector-tab-tools" type="button" class="seg-btn active" role="tab" aria-selected="true" data-inspector-tab="tools">Tools <span id="tools-count-badge">(0)</span></button>
            <button id="inspector-tab-resources" type="button" class="seg-btn" role="tab" aria-selected="false" data-inspector-tab="resources">Resources <span id="resources-count-badge">(0)</span></button>
            <button id="inspector-tab-history" type="button" class="seg-btn" role="tab" aria-selected="false" data-inspector-tab="history">History <span id="history-count-badge">(0)</span></button>
            <button id="inspector-tab-logs" type="button" class="seg-btn" role="tab" aria-selected="false" data-inspector-tab="logs">Logs <span id="logs-count-badge">(0)</span></button>
            <button id="inspector-tab-protocol" type="button" class="seg-btn" role="tab" aria-selected="false" data-inspector-tab="protocol">Protocol <span id="protocol-count-badge">(0)</span></button>
          </div>
        </div>

        <div id="inspector-tools-view" class="inspector-body">
          <div class="inspector-subbar">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <select id="mcp-tool-select" class="mcp-select" aria-label="Select MCP tool"></select>
              <div class="seg-group" role="tablist" aria-label="Request editor mode">
                <button id="mode-form-btn" type="button" class="seg-btn active" data-editor-mode="form">Form</button>
                <button id="mode-raw-btn" type="button" class="seg-btn" data-editor-mode="raw">Raw JSON-RPC</button>
              </div>
            </div>
            <button id="send-mcp-btn" type="button" class="btn-primary" style="height: 28px;">Execute tools/call</button>
          </div>

          <div class="mcp-split">
            <div class="mcp-pane">
              <div id="mcp-tool-meta" class="tool-meta">
                <div id="mcp-tool-title" class="tool-meta-name">Loading tools…</div>
                <div id="mcp-tool-desc" class="tool-meta-desc">Discovering capabilities via tools/list.</div>
              </div>

              <form id="mcp-tool-form" class="schema-form" novalidate></form>

              <div id="mcp-raw-wrap" class="raw-wrap hidden">
                <div class="pane-label">
                  <span>REQUEST PAYLOAD</span>
                  <span class="mono" style="color: var(--cyan);">jsonrpc: "2.0"</span>
                </div>
                <textarea id="mcp-req" class="mcp-editor" spellcheck="false" aria-label="Raw JSON-RPC request payload"></textarea>
              </div>
            </div>

            <div class="mcp-pane">
              <div class="pane-label">
                <span>RESPONSE</span>
                <div style="display: flex; align-items: center; gap: 6px;">
                  <span id="mcp-res-status" class="pill">—</span>
                  <span id="mcp-latency" class="mono" style="color: var(--emerald);">—</span>
                </div>
              </div>
              <div id="mcp-error-panel" class="error-panel hidden" role="alert">
                <div class="error-panel-head">
                  <span id="mcp-error-title" class="error-panel-title"></span>
                  <span id="mcp-error-code" class="pill pill-rose"></span>
                </div>
                <div id="mcp-error-message" class="error-panel-body"></div>
              </div>
              <div id="mcp-progress-strip" class="progress-strip hidden" aria-live="polite">
                <span id="mcp-progress-text">Streaming…</span>
                <span id="mcp-progress-count" class="mono">0/0</span>
              </div>
              <pre id="mcp-res" class="pre-out mcp-editor" style="overflow: auto;"></pre>
            </div>
          </div>
        </div>

        <div id="inspector-resources-view" class="inspector-body hidden">
          <div class="inspector-subbar">
            <span class="mono" style="font-size: 11.5px; color: var(--text-secondary);">resources/list → resources/read</span>
            <button id="refresh-resources-btn" type="button" class="btn-secondary">Refresh Resources</button>
          </div>

          <div class="mcp-split">
            <div class="mcp-pane">
              <div class="pane-label">
                <span>DISCOVERED RESOURCES</span>
                <span class="mono" style="color: var(--cyan);">resources/list</span>
              </div>
              <div id="mcp-resources-list" class="resource-list"></div>
            </div>

            <div class="mcp-pane">
              <div class="pane-label">
                <span id="mcp-resource-uri">RESOURCE CONTENT</span>
                <div style="display: flex; align-items: center; gap: 6px;">
                  <span id="mcp-resource-mime" class="pill">—</span>
                  <span id="mcp-resource-latency" class="mono" style="color: var(--emerald);">—</span>
                </div>
              </div>
              <div id="mcp-resource-error-panel" class="error-panel hidden" role="alert">
                <div class="error-panel-head">
                  <span id="mcp-resource-error-title" class="error-panel-title"></span>
                  <span id="mcp-resource-error-code" class="pill pill-rose"></span>
                </div>
                <div id="mcp-resource-error-message" class="error-panel-body"></div>
              </div>
              <pre id="mcp-resource-content" class="pre-out mcp-editor" style="overflow: auto;">Select a resource to inspect via resources/read.</pre>
            </div>
          </div>
        </div>

        <div id="inspector-history-view" class="inspector-body hidden">
          <div class="inspector-subbar">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <span class="mono" style="font-size: 11px; color: var(--text-secondary);">Diff:</span>
              <select id="history-diff-left" class="mcp-select" aria-label="Base run for diff"></select>
              <span class="mono" style="font-size: 11px; color: var(--text-muted);">vs</span>
              <select id="history-diff-right" class="mcp-select" aria-label="Comparison run for diff"></select>
            </div>
            <div style="display: flex; align-items: center; gap: 6px;">
              <div class="seg-group" role="tablist" aria-label="History output mode">
                <button id="history-mode-detail-btn" type="button" class="seg-btn active" data-history-mode="detail">Response</button>
                <button id="history-mode-diff-btn" type="button" class="seg-btn" data-history-mode="diff">Diff</button>
              </div>
              <button id="clear-history-btn" type="button" class="btn-secondary">Clear</button>
            </div>
          </div>

          <div class="mcp-split">
            <div class="mcp-pane">
              <div class="pane-label">
                <span>SESSION RUNS</span>
                <span class="mono" style="color: var(--text-muted);">max 100</span>
              </div>
              <div id="mcp-history-list" class="history-list">
                <div class="empty-note">Execute an MCP tool call to record session run history.</div>
              </div>
            </div>

            <div class="mcp-pane">
              <div class="pane-label">
                <span id="history-pane-title">SELECTED RESPONSE</span>
                <span id="history-pane-meta" class="mono" style="color: var(--cyan);">—</span>
              </div>
              <pre id="mcp-history-detail" class="pre-out mcp-editor" style="overflow: auto;">Select a recorded run to inspect its response, replay it, or compare two runs.</pre>
              <div id="mcp-history-diff" class="diff-view hidden" aria-label="Response diff"></div>
            </div>
          </div>
        </div>

        <div id="inspector-logs-view" class="inspector-body hidden">
          <div class="inspector-subbar">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <label for="log-level-select" class="mono" style="font-size: 11.5px; color: var(--text-secondary);">logging/setLevel:</label>
              <select id="log-level-select" class="mcp-select" aria-label="Minimum server log level">
                <option value="debug">debug</option>
                <option value="info">info</option>
                <option value="notice">notice</option>
                <option value="warning">warning</option>
                <option value="error">error</option>
                <option value="critical">critical</option>
                <option value="alert">alert</option>
                <option value="emergency">emergency</option>
              </select>
              <span id="log-level-status" class="pill pill-cyan">level: debug</span>
            </div>
            <button id="clear-logs-btn" type="button" class="btn-secondary">Clear Logs</button>
          </div>

          <div class="stream-pane">
            <div id="mcp-logs-error-panel" class="error-panel hidden" role="alert">
              <div class="error-panel-head">
                <span id="mcp-logs-error-title" class="error-panel-title"></span>
                <span id="mcp-logs-error-code" class="pill pill-rose"></span>
              </div>
              <div id="mcp-logs-error-message" class="error-panel-body"></div>
            </div>
            <div id="mcp-logs-list" class="stream-list">
              <div class="empty-note">Live progress and server log notifications will stream here during MCP tool calls.</div>
            </div>
          </div>
        </div>

        <div id="inspector-protocol-view" class="inspector-body hidden">
          <div class="inspector-subbar">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <span class="mono" style="font-size: 11.5px; color: var(--text-secondary);">JSON-RPC 2.0 Traffic</span>
              <select id="protocol-filter-select" class="mcp-select" aria-label="Filter protocol frames">
                <option value="all">All frames</option>
                <option value="outgoing">Outgoing requests</option>
                <option value="incoming">Incoming responses</option>
                <option value="notification">Server notifications</option>
              </select>
            </div>
            <button id="clear-protocol-btn" type="button" class="btn-secondary">Clear Traffic</button>
          </div>

          <div class="stream-pane">
            <div id="mcp-protocol-list" class="stream-list">
              <div class="empty-note">Chronological JSON-RPC 2.0 requests, notifications, and responses appear here.</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  </main>

  <script>
    const MISSION_CONTROL_MODE = ${serializeForScript(mode)};
    const IS_DEMO_MODE = MISSION_CONTROL_MODE === 'demo';
    ${demoScriptBlock}

    let rpcIdCounter = 1;
    let discoveredTools = [];
    let discoveredResources = [];
    let activeToolName = '';
    let activeCliToolName = '';
    let activeInspectorTab = 'tools';
    let editorMode = 'form';
    let jsonMode = false;
    let formStateByTool = Object.create(null);
    let rawModified = false;
    let activeResourceUri = '';

    const MAX_HISTORY_ENTRIES = 100;
    const MAX_LOG_ENTRIES = 500;
    const MAX_PROTOCOL_FRAMES = 500;
    let runHistoryCounter = 1;
    let logEntryCounter = 1;
    let protocolFrameCounter = 1;
    let runHistory = [];
    let liveLogs = [];
    let protocolFrames = [];
    let selectedHistoryId = null;
    let historyViewMode = 'detail';
    let diffLeftId = null;
    let diffRightId = null;
    let protocolFilter = 'all';
    let currentLogLevel = 'debug';

    const workspaceEl = document.getElementById('workspace-path');
    const cliTabsEl = document.getElementById('cli-cmd-tabs');
    const cliOutputEl = document.getElementById('cli-output');
    const mcpSelectEl = document.getElementById('mcp-tool-select');
    const mcpToolTitleEl = document.getElementById('mcp-tool-title');
    const mcpToolDescEl = document.getElementById('mcp-tool-desc');
    const mcpFormEl = document.getElementById('mcp-tool-form');
    const mcpRawWrapEl = document.getElementById('mcp-raw-wrap');
    const mcpReqEl = document.getElementById('mcp-req');
    const mcpResEl = document.getElementById('mcp-res');
    const mcpResStatusEl = document.getElementById('mcp-res-status');
    const mcpLatencyEl = document.getElementById('mcp-latency');
    const mcpResourcesListEl = document.getElementById('mcp-resources-list');
    const mcpResourceUriEl = document.getElementById('mcp-resource-uri');
    const mcpResourceMimeEl = document.getElementById('mcp-resource-mime');
    const mcpResourceLatencyEl = document.getElementById('mcp-resource-latency');
    const mcpResourceContentEl = document.getElementById('mcp-resource-content');
    const mcpProgressStripEl = document.getElementById('mcp-progress-strip');
    const mcpProgressTextEl = document.getElementById('mcp-progress-text');
    const mcpProgressCountEl = document.getElementById('mcp-progress-count');
    const mcpHistoryListEl = document.getElementById('mcp-history-list');
    const mcpHistoryDetailEl = document.getElementById('mcp-history-detail');
    const mcpHistoryDiffEl = document.getElementById('mcp-history-diff');
    const historyDiffLeftEl = document.getElementById('history-diff-left');
    const historyDiffRightEl = document.getElementById('history-diff-right');
    const historyPaneTitleEl = document.getElementById('history-pane-title');
    const historyPaneMetaEl = document.getElementById('history-pane-meta');
    const logLevelSelectEl = document.getElementById('log-level-select');
    const logLevelStatusEl = document.getElementById('log-level-status');
    const mcpLogsListEl = document.getElementById('mcp-logs-list');
    const protocolFilterSelectEl = document.getElementById('protocol-filter-select');
    const mcpProtocolListEl = document.getElementById('mcp-protocol-list');
    const csrfMetaEl = document.querySelector('meta[name="super-csrf-token"]');
    const csrfToken = csrfMetaEl ? (csrfMetaEl.getAttribute('content') || '').trim() : '';

    function buildApiHeaders() {
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) {
        headers['X-Super-CSRF-Token'] = csrfToken;
      }
      return headers;
    }

    function nextRpcId() {
      const id = rpcIdCounter;
      rpcIdCounter += 1;
      return id;
    }

    function getWorkspace() {
      return workspaceEl.value.trim();
    }

    function escapeHtmlClient(value) {
      return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    }

    function deriveCliCommandLabel(toolName) {
      if (toolName === 'super_secret_scan') return 'scan';
      return toolName.startsWith('super_') ? toolName.slice('super_'.length) : toolName;
    }

    function showErrorPanel(prefix, title, code, message) {
      const panel = document.getElementById(prefix + '-error-panel');
      const titleEl = document.getElementById(prefix + '-error-title');
      const codeEl = document.getElementById(prefix + '-error-code');
      const msgEl = document.getElementById(prefix + '-error-message');
      if (!panel) return;
      titleEl.textContent = title;
      codeEl.textContent = code;
      msgEl.textContent = message;
      panel.classList.remove('hidden');
    }

    function hideErrorPanel(prefix) {
      const panel = document.getElementById(prefix + '-error-panel');
      if (panel) panel.classList.add('hidden');
    }

    function setMcpStatusPill(kind, label) {
      const pill = document.getElementById('mcp-status-pill');
      if (!pill) return;
      if (kind === 'ok') {
        pill.className = 'pill pill-emerald';
        pill.innerHTML = '<span class="dot-pulse"></span>' + escapeHtmlClient(label);
      } else if (kind === 'demo') {
        pill.className = 'pill pill-amber';
        pill.innerHTML = '<span class="dot-pulse dot-amber"></span>' + escapeHtmlClient(label);
      } else {
        pill.className = 'pill pill-rose';
        pill.innerHTML = '<span class="dot-pulse dot-rose"></span>' + escapeHtmlClient(label);
      }
    }

    function formatClockTime(isoString) {
      try {
        return new Date(isoString).toLocaleTimeString([], { hour12: false });
      } catch {
        return isoString;
      }
    }

    function recordProtocolFrame(direction, payload) {
      if (!payload || typeof payload !== 'object') return;
      const hasId = Object.prototype.hasOwnProperty.call(payload, 'id') && payload.id !== undefined;
      let kind = direction === 'outgoing' ? 'request' : 'response';
      if (direction === 'incoming' && !hasId && typeof payload.method === 'string') {
        kind = 'notification';
      } else if (direction === 'incoming' && payload.error) {
        kind = 'error';
      }
      const entry = {
        id: protocolFrameCounter++,
        timestamp: new Date().toISOString(),
        direction,
        kind,
        method: typeof payload.method === 'string'
          ? payload.method
          : (hasId ? ('id=' + String(payload.id)) : 'frame'),
        payload
      };
      protocolFrames.push(entry);
      if (protocolFrames.length > MAX_PROTOCOL_FRAMES) {
        protocolFrames.shift();
      }
      document.getElementById('protocol-count-badge').textContent = '(' + protocolFrames.length + ')';
      renderProtocolFrames();
    }

    function appendLogEntry(entry) {
      liveLogs.push({
        id: logEntryCounter++,
        timestamp: new Date().toISOString(),
        ...entry
      });
      if (liveLogs.length > MAX_LOG_ENTRIES) {
        liveLogs.shift();
      }
      document.getElementById('logs-count-badge').textContent = '(' + liveLogs.length + ')';
      renderLogsList();
    }

    function handleIncomingNotification(frame) {
      if (!frame || typeof frame !== 'object') return;
      const params = frame.params && typeof frame.params === 'object' ? frame.params : {};
      if (frame.method === 'notifications/progress') {
        const progress = typeof params.progress === 'number' ? params.progress : 0;
        const total = typeof params.total === 'number' ? params.total : null;
        const msg = typeof params.message === 'string' ? params.message : 'Progress update';
        if (mcpProgressStripEl) {
          mcpProgressStripEl.classList.remove('hidden');
          mcpProgressTextEl.textContent = msg;
          mcpProgressCountEl.textContent = total !== null ? (progress + '/' + total) : String(progress);
        }
        appendLogEntry({
          kind: 'progress',
          level: 'progress',
          logger: 'progress:' + String(params.progressToken ?? ''),
          message: msg + (total !== null ? (' (' + progress + '/' + total + ')') : (' (' + progress + ')'))
        });
        return;
      }
      if (frame.method === 'notifications/message') {
        const level = typeof params.level === 'string' ? params.level : 'info';
        const logger = typeof params.logger === 'string' ? params.logger : 'server';
        const dataText = typeof params.data === 'string'
          ? params.data
          : JSON.stringify(params.data ?? {}, null, 2);
        appendLogEntry({
          kind: 'log',
          level,
          logger,
          message: dataText
        });
      }
    }

    function parseSseEventBlock(block) {
      const lines = block.split(/\\r?\\n/);
      const dataLines = [];
      for (const line of lines) {
        if (line.startsWith('data:')) {
          const raw = line.slice(5);
          dataLines.push(raw.startsWith(' ') ? raw.slice(1) : raw);
        }
      }
      if (dataLines.length === 0) return null;
      const joined = dataLines.join('\\n').trim();
      if (!joined) return null;
      try {
        return JSON.parse(joined);
      } catch {
        return null;
      }
    }

    async function postMcp(payload, options) {
      const opts = options || {};
      const wantStream = Boolean(opts.stream);
      recordProtocolFrame('outgoing', payload);

      const handleNotif = (frame) => {
        recordProtocolFrame('incoming', frame);
        handleIncomingNotification(frame);
        if (typeof opts.onNotification === 'function') {
          opts.onNotification(frame);
        }
      };

      if (IS_DEMO_MODE) {
        const json = await simulateDemoMcp(payload, { onNotification: handleNotif });
        recordProtocolFrame('incoming', json);
        return { ok: true, httpStatus: 200, json };
      }

      const headers = buildApiHeaders();
      headers['Accept'] = wantStream ? 'text/event-stream, application/json' : 'application/json';

      let res;
      try {
        res = await fetch('/api/mcp', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: opts.signal
        });
      } catch (err) {
        return {
          ok: false,
          httpStatus: 0,
          errorKind: 'network',
          errorTitle: 'Network Error',
          errorCode: 'NETWORK',
          errorMessage: err instanceof Error ? err.message : String(err)
        };
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalResponse = null;

        const processFrame = (frame) => {
          if (!frame || typeof frame !== 'object') return;
          const isResponse =
            Object.prototype.hasOwnProperty.call(frame, 'id') &&
            frame.id !== undefined &&
            ('result' in frame || 'error' in frame);
          if (isResponse) {
            finalResponse = frame;
            recordProtocolFrame('incoming', frame);
          } else {
            handleNotif(frame);
          }
        };

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\\r?\\n\\r?\\n/);
            buffer = blocks.pop() || '';
            for (const block of blocks) {
              const parsedFrame = parseSseEventBlock(block);
              if (parsedFrame) processFrame(parsedFrame);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim().length > 0) {
            const parsedFrame = parseSseEventBlock(buffer);
            if (parsedFrame) processFrame(parsedFrame);
          }
        } catch (err) {
          return {
            ok: false,
            httpStatus: res.status,
            errorKind: 'network',
            errorTitle: 'SSE Stream Error',
            errorCode: 'STREAM',
            errorMessage: err instanceof Error ? err.message : String(err)
          };
        }

        if (!finalResponse) {
          return {
            ok: false,
            httpStatus: res.status,
            errorKind: 'parse',
            errorTitle: 'Incomplete SSE Stream',
            errorCode: 'STREAM',
            errorMessage: 'SSE stream ended without a JSON-RPC response frame.'
          };
        }

        return { ok: true, httpStatus: res.status, json: finalResponse };
      }

      const rawText = await res.text();
      let parsed = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }

      if (parsed && typeof parsed === 'object') {
        recordProtocolFrame('incoming', parsed);
      }

      if (!res.ok) {
        const rpcErr = parsed && parsed.error;
        const msg = rpcErr
          ? (rpcErr.message || ('JSON-RPC error ' + rpcErr.code))
          : (rawText || ('Request failed with HTTP ' + res.status));
        return {
          ok: false,
          httpStatus: res.status,
          json: parsed,
          rawText,
          errorKind: 'http',
          errorTitle: 'HTTP ' + res.status + ' Error',
          errorCode: 'HTTP ' + res.status,
          errorMessage: msg
        };
      }
      if (!parsed || typeof parsed !== 'object') {
        return {
          ok: false,
          httpStatus: res.status,
          rawText,
          errorKind: 'parse',
          errorTitle: 'Invalid Server JSON',
          errorCode: 'PARSE',
          errorMessage: rawText || 'Empty response from /api/mcp'
        };
      }

      return { ok: true, httpStatus: res.status, json: parsed };
    }

    async function runTool(tool, args) {
      if (IS_DEMO_MODE) {
        return { ok: true, payload: simulateDemoTool(tool, args) };
      }

      try {
        const res = await fetch('/api/run', {
          method: 'POST',
          headers: buildApiHeaders(),
          body: JSON.stringify({ tool, arguments: args })
        });
        const text = await res.text();
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        if (!res.ok) {
          return {
            ok: false,
            errorTitle: 'HTTP ' + res.status + ' Error',
            errorCode: 'HTTP ' + res.status,
            errorMessage: (data && data.error) || text || ('HTTP ' + res.status)
          };
        }
        return { ok: true, payload: data };
      } catch (err) {
        return {
          ok: false,
          errorTitle: 'Network Error',
          errorCode: 'NETWORK',
          errorMessage: err instanceof Error ? err.message : String(err)
        };
      }
    }

    function getToolByName(name) {
      return discoveredTools.find((t) => t.name === name) || null;
    }

    function getDefaultFormState(tool) {
      const state = Object.create(null);
      const props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
      const ws = getWorkspace();
      for (const [key, def] of Object.entries(props)) {
        if (def && def.type === 'boolean') {
          state[key] = false;
        } else if (key === 'path' && ws) {
          state[key] = ws;
        } else {
          state[key] = '';
        }
      }
      return state;
    }

    function getFormState(tool) {
      if (!tool) return {};
      if (!formStateByTool[tool.name]) {
        formStateByTool[tool.name] = getDefaultFormState(tool);
      }
      return formStateByTool[tool.name];
    }

    function buildArgumentsFromForm(tool) {
      const args = {};
      if (!tool || !tool.inputSchema || !tool.inputSchema.properties) return args;
      const state = getFormState(tool);
      const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
      for (const [key, def] of Object.entries(tool.inputSchema.properties)) {
        const val = state[key];
        const isReq = required.includes(key);
        if (def.type === 'boolean') {
          if (val === true || isReq) {
            args[key] = Boolean(val);
          }
        } else if (def.type === 'number' || def.type === 'integer') {
          if (val !== '' && val !== undefined && val !== null) {
            const num = Number(val);
            if (!Number.isNaN(num)) args[key] = num;
          }
        } else {
          if (typeof val === 'string' && val.trim().length > 0) {
            args[key] = val.trim();
          } else if (isReq) {
            args[key] = '';
          }
        }
      }
      return args;
    }

    function syncRawEditorFromForm() {
      const tool = getToolByName(activeToolName);
      if (!tool) return;
      const payload = {
        jsonrpc: '2.0',
        id: rpcIdCounter,
        method: 'tools/call',
        params: {
          name: tool.name,
          arguments: buildArgumentsFromForm(tool)
        }
      };
      mcpReqEl.value = JSON.stringify(payload, null, 2);
      rawModified = false;
    }

    function renderToolForm(tool) {
      mcpFormEl.innerHTML = '';
      if (!tool) {
        mcpToolTitleEl.textContent = 'No tools discovered';
        mcpToolDescEl.textContent = 'Check server connection or error details.';
        return;
      }

      mcpToolTitleEl.textContent = tool.name;
      mcpToolDescEl.textContent = tool.description || 'No description provided.';

      const schema = tool.inputSchema || { type: 'object', properties: {} };
      const properties = schema.properties || {};
      const requiredList = Array.isArray(schema.required) ? schema.required : [];
      const entries = Object.entries(properties);

      if (entries.length === 0) {
        const note = document.createElement('div');
        note.className = 'empty-note';
        note.textContent = 'This tool takes no input parameters.';
        mcpFormEl.appendChild(note);
        syncRawEditorFromForm();
        return;
      }

      const state = getFormState(tool);

      for (const [propName, propDef] of entries) {
        const isRequired = requiredList.includes(propName);
        const propType = (propDef && propDef.type) || 'string';
        const propDesc = (propDef && propDef.description) || '';
        const fieldId = 'mcp-arg-' + tool.name + '-' + propName;

        if (propType === 'boolean') {
          const row = document.createElement('label');
          row.className = 'form-check-row';
          row.setAttribute('for', fieldId);

          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.id = fieldId;
          checkbox.checked = Boolean(state[propName]);
          checkbox.setAttribute('data-arg-name', propName);
          checkbox.setAttribute('data-arg-type', 'boolean');
          if (isRequired) checkbox.required = true;
          checkbox.addEventListener('change', () => {
            state[propName] = checkbox.checked;
            syncRawEditorFromForm();
          });

          const textCol = document.createElement('div');
          textCol.style.display = 'flex';
          textCol.style.flexDirection = 'column';
          textCol.style.gap = '2px';

          const labelSpan = document.createElement('span');
          labelSpan.className = 'form-label';
          labelSpan.textContent = propName;
          if (isRequired) {
            const req = document.createElement('span');
            req.className = 'required-mark';
            req.textContent = '*';
            labelSpan.appendChild(req);
          }

          textCol.appendChild(labelSpan);
          if (propDesc) {
            const desc = document.createElement('span');
            desc.className = 'form-desc';
            desc.textContent = propDesc;
            textCol.appendChild(desc);
          }

          row.appendChild(checkbox);
          row.appendChild(textCol);
          mcpFormEl.appendChild(row);
        } else {
          const field = document.createElement('div');
          field.className = 'form-field';

          const labelRow = document.createElement('div');
          labelRow.className = 'form-label-row';

          const label = document.createElement('label');
          label.className = 'form-label';
          label.setAttribute('for', fieldId);
          label.textContent = propName;
          if (isRequired) {
            const req = document.createElement('span');
            req.className = 'required-mark';
            req.textContent = '*';
            label.appendChild(req);
          }

          const typeTag = document.createElement('span');
          typeTag.className = 'form-type-tag';
          typeTag.textContent = propType;

          labelRow.appendChild(label);
          labelRow.appendChild(typeTag);

          const input = document.createElement('input');
          input.className = 'form-input';
          input.id = fieldId;
          input.type = (propType === 'number' || propType === 'integer') ? 'number' : 'text';
          input.value = state[propName] !== undefined && state[propName] !== null ? String(state[propName]) : '';
          input.placeholder = propName === 'path' ? (getWorkspace() || 'Optional path') : ('Enter ' + propName + (isRequired ? ' (required)' : ' (optional)'));
          input.setAttribute('data-arg-name', propName);
          input.setAttribute('data-arg-type', propType);
          if (isRequired) input.required = true;
          input.addEventListener('input', () => {
            state[propName] = input.value;
            syncRawEditorFromForm();
          });

          field.appendChild(labelRow);
          field.appendChild(input);
          if (propDesc) {
            const desc = document.createElement('div');
            desc.className = 'form-desc';
            desc.textContent = propDesc;
            field.appendChild(desc);
          }
          mcpFormEl.appendChild(field);
        }
      }

      syncRawEditorFromForm();
    }

    function syncFormFromRawEditor() {
      try {
        const parsed = JSON.parse(mcpReqEl.value);
        if (
          parsed &&
          parsed.method === 'tools/call' &&
          parsed.params &&
          typeof parsed.params.name === 'string' &&
          parsed.params.arguments &&
          typeof parsed.params.arguments === 'object'
        ) {
          const tool = getToolByName(parsed.params.name);
          if (tool) {
            activeToolName = tool.name;
            mcpSelectEl.value = tool.name;
            const nextState = getDefaultFormState(tool);
            for (const [k, v] of Object.entries(parsed.params.arguments)) {
              nextState[k] = v;
            }
            formStateByTool[tool.name] = nextState;
            renderToolForm(tool);
            mcpReqEl.value = JSON.stringify(parsed, null, 2);
          }
        }
      } catch {
        // Leave raw editor untouched while user is typing invalid JSON.
      }
    }

    function setEditorMode(nextMode) {
      editorMode = nextMode;
      document.getElementById('mode-form-btn').classList.toggle('active', nextMode === 'form');
      document.getElementById('mode-raw-btn').classList.toggle('active', nextMode === 'raw');
      mcpFormEl.classList.toggle('hidden', nextMode !== 'form');
      mcpRawWrapEl.classList.toggle('hidden', nextMode !== 'raw');
      if (nextMode === 'form' && rawModified) {
        syncFormFromRawEditor();
      } else if (nextMode === 'raw' && !rawModified) {
        syncRawEditorFromForm();
      }
    }

    function setInspectorTab(tab) {
      activeInspectorTab = tab;
      const tabs = ['tools', 'resources', 'history', 'logs', 'protocol'];
      for (const name of tabs) {
        const btn = document.getElementById('inspector-tab-' + name);
        const view = document.getElementById('inspector-' + name + '-view');
        const isActive = tab === name;
        if (btn) {
          btn.classList.toggle('active', isActive);
          btn.setAttribute('aria-selected', String(isActive));
        }
        if (view) {
          view.classList.toggle('hidden', !isActive);
        }
      }

      if (tab === 'resources' && discoveredResources.length > 0 && !activeResourceUri) {
        void readResource(discoveredResources[0].uri);
      } else if (tab === 'history') {
        renderHistoryView();
      } else if (tab === 'logs') {
        renderLogsList();
      } else if (tab === 'protocol') {
        renderProtocolFrames();
      }
    }

    function recordRunHistory(entry) {
      runHistory.unshift(entry);
      if (runHistory.length > MAX_HISTORY_ENTRIES) {
        runHistory.length = MAX_HISTORY_ENTRIES;
      }
      selectedHistoryId = entry.id;
      if (runHistory.length >= 2) {
        diffRightId = runHistory[0].id;
        diffLeftId = runHistory[1].id;
      } else if (runHistory.length === 1) {
        diffLeftId = runHistory[0].id;
        diffRightId = runHistory[0].id;
      }
      document.getElementById('history-count-badge').textContent = '(' + runHistory.length + ')';
      renderHistoryView();
    }

    function replayHistoryRun(entry) {
      if (!entry || !entry.request) return;
      const reqCopy = JSON.parse(JSON.stringify(entry.request));
      if (reqCopy && typeof reqCopy === 'object') {
        reqCopy.id = nextRpcId();
      }
      mcpReqEl.value = JSON.stringify(reqCopy, null, 2);

      if (
        reqCopy &&
        reqCopy.method === 'tools/call' &&
        reqCopy.params &&
        typeof reqCopy.params.name === 'string' &&
        getToolByName(reqCopy.params.name)
      ) {
        const tool = getToolByName(reqCopy.params.name);
        activeToolName = tool.name;
        mcpSelectEl.value = tool.name;
        const nextState = getDefaultFormState(tool);
        let hasComplexArgs = false;
        if (reqCopy.params.arguments && typeof reqCopy.params.arguments === 'object') {
          for (const [k, v] of Object.entries(reqCopy.params.arguments)) {
            if (v !== null && typeof v === 'object') {
              hasComplexArgs = true;
            } else {
              nextState[k] = v;
            }
          }
        }
        formStateByTool[tool.name] = nextState;
        renderToolForm(tool);
        mcpReqEl.value = JSON.stringify(reqCopy, null, 2);
        rawModified = hasComplexArgs || entry.editorMode === 'raw';
        setEditorMode(rawModified ? 'raw' : 'form');
      } else {
        rawModified = true;
        setEditorMode('raw');
      }
      setInspectorTab('tools');
    }

    function computeLineDiff(leftText, rightText) {
      const a = String(leftText || '').split('\\n');
      const b = String(rightText || '').split('\\n');
      const m = a.length;
      const n = b.length;

      if (m * n > 250000) {
        const out = [];
        const maxLen = Math.max(m, n);
        for (let i = 0; i < maxLen; i += 1) {
          if (i < m && i < n && a[i] === b[i]) {
            out.push({ type: 'ctx', text: a[i] });
          } else {
            if (i < m) out.push({ type: 'del', text: a[i] });
            if (i < n) out.push({ type: 'add', text: b[i] });
          }
        }
        return out;
      }

      const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
      for (let i = m - 1; i >= 0; i -= 1) {
        for (let j = n - 1; j >= 0; j -= 1) {
          if (a[i] === b[j]) {
            dp[i][j] = dp[i + 1][j + 1] + 1;
          } else {
            dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
          }
        }
      }

      const diff = [];
      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (a[i] === b[j]) {
          diff.push({ type: 'ctx', text: a[i] });
          i += 1;
          j += 1;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          diff.push({ type: 'del', text: a[i] });
          i += 1;
        } else {
          diff.push({ type: 'add', text: b[j] });
          j += 1;
        }
      }
      while (i < m) {
        diff.push({ type: 'del', text: a[i] });
        i += 1;
      }
      while (j < n) {
        diff.push({ type: 'add', text: b[j] });
        j += 1;
      }
      return diff;
    }

    function setHistoryViewMode(mode) {
      historyViewMode = mode;
      document.getElementById('history-mode-detail-btn').classList.toggle('active', mode === 'detail');
      document.getElementById('history-mode-diff-btn').classList.toggle('active', mode === 'diff');
      mcpHistoryDetailEl.classList.toggle('hidden', mode !== 'detail');
      mcpHistoryDiffEl.classList.toggle('hidden', mode !== 'diff');
      renderHistoryRightPane();
    }

    function renderHistoryRightPane() {
      if (historyViewMode === 'diff') {
        const left = runHistory.find((r) => r.id === diffLeftId) || null;
        const right = runHistory.find((r) => r.id === diffRightId) || null;
        historyPaneTitleEl.textContent = 'RESPONSE DIFF';
        mcpHistoryDiffEl.innerHTML = '';

        if (!left || !right) {
          historyPaneMetaEl.textContent = 'Select 2 runs';
          const note = document.createElement('div');
          note.className = 'empty-note';
          note.style.margin = '10px';
          note.textContent = 'Run at least two tool calls and select them above to compare responses.';
          mcpHistoryDiffEl.appendChild(note);
          return;
        }

        historyPaneMetaEl.textContent = '#' + left.id + ' → #' + right.id;
        const leftText = typeof left.response === 'string' ? left.response : JSON.stringify(left.response, null, 2);
        const rightText = typeof right.response === 'string' ? right.response : JSON.stringify(right.response, null, 2);
        const lines = computeLineDiff(leftText, rightText);
        let added = 0;
        let removed = 0;
        for (const item of lines) {
          const lineEl = document.createElement('div');
          lineEl.className = 'diff-line ' + (item.type === 'add' ? 'diff-add' : item.type === 'del' ? 'diff-del' : 'diff-ctx');
          const prefix = item.type === 'add' ? '+ ' : item.type === 'del' ? '- ' : '  ';
          if (item.type === 'add') added += 1;
          if (item.type === 'del') removed += 1;
          lineEl.textContent = prefix + item.text;
          mcpHistoryDiffEl.appendChild(lineEl);
        }
        historyPaneMetaEl.textContent = '#' + left.id + ' → #' + right.id + ' (+' + added + ' / -' + removed + ')';
        return;
      }

      const selected = runHistory.find((r) => r.id === selectedHistoryId) || runHistory[0] || null;
      historyPaneTitleEl.textContent = 'SELECTED RESPONSE';
      if (!selected) {
        historyPaneMetaEl.textContent = '—';
        mcpHistoryDetailEl.textContent = 'Select a recorded run to inspect its response, replay it, or compare two runs.';
        return;
      }
      historyPaneMetaEl.textContent = '#' + selected.id + ' · ' + selected.toolName + ' · ' + selected.elapsedMs;
      mcpHistoryDetailEl.textContent = typeof selected.response === 'string'
        ? selected.response
        : JSON.stringify(selected.response, null, 2);
    }

    function renderHistoryView() {
      historyDiffLeftEl.innerHTML = '';
      historyDiffRightEl.innerHTML = '';
      for (const run of runHistory) {
        const label = '#' + run.id + ' ' + run.toolName + ' (' + run.statusLabel + ')';
        const optL = document.createElement('option');
        optL.value = String(run.id);
        optL.textContent = label;
        historyDiffLeftEl.appendChild(optL);

        const optR = document.createElement('option');
        optR.value = String(run.id);
        optR.textContent = label;
        historyDiffRightEl.appendChild(optR);
      }
      if (diffLeftId !== null) historyDiffLeftEl.value = String(diffLeftId);
      if (diffRightId !== null) historyDiffRightEl.value = String(diffRightId);

      mcpHistoryListEl.innerHTML = '';
      if (runHistory.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-note';
        empty.textContent = 'Execute an MCP tool call to record session run history.';
        mcpHistoryListEl.appendChild(empty);
        renderHistoryRightPane();
        return;
      }

      for (const run of runHistory) {
        const item = document.createElement('div');
        item.className = 'history-item' + (run.id === selectedHistoryId ? ' active' : '');
        item.setAttribute('data-history-id', String(run.id));
        item.addEventListener('click', () => {
          selectedHistoryId = run.id;
          setHistoryViewMode('detail');
          renderHistoryView();
        });

        const head = document.createElement('div');
        head.className = 'history-item-head';

        const title = document.createElement('span');
        title.className = 'mono';
        title.style.fontWeight = '600';
        title.style.color = 'var(--emerald)';
        title.textContent = '#' + run.id + ' ' + run.toolName;

        const statusPill = document.createElement('span');
        statusPill.className = 'pill ' + (run.status === 'ok' ? 'pill-emerald' : run.status === 'demo' ? 'pill-amber' : 'pill-rose');
        statusPill.textContent = run.statusLabel;

        head.appendChild(title);
        head.appendChild(statusPill);

        const meta = document.createElement('div');
        meta.className = 'history-item-meta';

        const timeSpan = document.createElement('span');
        timeSpan.textContent = formatClockTime(run.timestamp) + ' · ' + run.elapsedMs;

        const actions = document.createElement('div');
        actions.className = 'history-actions';

        const replayBtn = document.createElement('button');
        replayBtn.type = 'button';
        replayBtn.className = 'btn-mini';
        replayBtn.textContent = 'Replay';
        replayBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          replayHistoryRun(run);
        });

        const diffBtn = document.createElement('button');
        diffBtn.type = 'button';
        diffBtn.className = 'btn-mini';
        diffBtn.textContent = 'Diff';
        diffBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (selectedHistoryId && selectedHistoryId !== run.id) {
            diffLeftId = selectedHistoryId;
            diffRightId = run.id;
          } else {
            diffRightId = run.id;
          }
          setHistoryViewMode('diff');
          renderHistoryView();
        });

        actions.appendChild(replayBtn);
        actions.appendChild(diffBtn);
        meta.appendChild(timeSpan);
        meta.appendChild(actions);

        item.appendChild(head);
        item.appendChild(meta);
        mcpHistoryListEl.appendChild(item);
      }

      renderHistoryRightPane();
    }

    function getLogBadgeClass(level) {
      if (level === 'progress') return 'pill pill-cyan';
      if (level === 'notice') return 'pill pill-emerald';
      if (level === 'warning') return 'pill pill-amber';
      if (level === 'error' || level === 'critical' || level === 'alert' || level === 'emergency') {
        return 'pill pill-rose';
      }
      if (level === 'info') return 'pill pill-cyan';
      return 'pill';
    }

    function renderLogsList() {
      mcpLogsListEl.innerHTML = '';
      if (liveLogs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-note';
        empty.textContent = 'Live progress and server log notifications will stream here during MCP tool calls.';
        mcpLogsListEl.appendChild(empty);
        return;
      }

      for (const entry of liveLogs) {
        const row = document.createElement('div');
        row.className = 'log-row';

        const head = document.createElement('div');
        head.className = 'log-head';

        const left = document.createElement('div');
        left.style.display = 'flex';
        left.style.alignItems = 'center';
        left.style.gap = '6px';

        const levelPill = document.createElement('span');
        levelPill.className = getLogBadgeClass(entry.level);
        levelPill.textContent = String(entry.level || 'info').toUpperCase();

        const loggerSpan = document.createElement('span');
        loggerSpan.style.color = 'var(--text-secondary)';
        loggerSpan.textContent = entry.logger || 'server';

        left.appendChild(levelPill);
        left.appendChild(loggerSpan);

        const timeSpan = document.createElement('span');
        timeSpan.style.color = 'var(--text-muted)';
        timeSpan.textContent = formatClockTime(entry.timestamp);

        head.appendChild(left);
        head.appendChild(timeSpan);

        const body = document.createElement('pre');
        body.className = 'log-body';
        body.textContent = entry.message;

        row.appendChild(head);
        row.appendChild(body);
        mcpLogsListEl.appendChild(row);
      }
      mcpLogsListEl.scrollTop = mcpLogsListEl.scrollHeight;
    }

    function renderProtocolFrames() {
      mcpProtocolListEl.innerHTML = '';
      const filtered = protocolFrames.filter((f) => {
        if (protocolFilter === 'all') return true;
        if (protocolFilter === 'outgoing') return f.direction === 'outgoing';
        if (protocolFilter === 'incoming') return f.direction === 'incoming' && f.kind !== 'notification';
        if (protocolFilter === 'notification') return f.kind === 'notification';
        return true;
      });

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-note';
        empty.textContent = 'No JSON-RPC 2.0 frames match the current filter.';
        mcpProtocolListEl.appendChild(empty);
        return;
      }

      for (const frame of filtered) {
        const row = document.createElement('div');
        row.className = 'proto-row';

        const head = document.createElement('div');
        head.className = 'proto-head';

        const left = document.createElement('div');
        left.style.display = 'flex';
        left.style.alignItems = 'center';
        left.style.gap = '6px';

        const dirPill = document.createElement('span');
        if (frame.direction === 'outgoing') {
          dirPill.className = 'pill pill-cyan';
          dirPill.textContent = '→ OUT';
        } else if (frame.kind === 'notification') {
          dirPill.className = 'pill pill-amber';
          dirPill.textContent = '← NOTIF';
        } else if (frame.kind === 'error') {
          dirPill.className = 'pill pill-rose';
          dirPill.textContent = '← ERR';
        } else {
          dirPill.className = 'pill pill-emerald';
          dirPill.textContent = '← IN';
        }

        const methodSpan = document.createElement('span');
        methodSpan.style.fontWeight = '600';
        methodSpan.textContent = frame.method;

        left.appendChild(dirPill);
        left.appendChild(methodSpan);

        const timeSpan = document.createElement('span');
        timeSpan.style.color = 'var(--text-muted)';
        timeSpan.textContent = '#' + frame.id + ' · ' + formatClockTime(frame.timestamp);

        head.appendChild(left);
        head.appendChild(timeSpan);

        const body = document.createElement('pre');
        body.className = 'proto-body';
        body.textContent = JSON.stringify(frame.payload, null, 2);

        row.appendChild(head);
        row.appendChild(body);
        mcpProtocolListEl.appendChild(row);
      }
      mcpProtocolListEl.scrollTop = mcpProtocolListEl.scrollHeight;
    }

    async function setServerLogLevel(level) {
      hideErrorPanel('mcp-logs');
      const outcome = await postMcp({
        jsonrpc: '2.0',
        id: nextRpcId(),
        method: 'logging/setLevel',
        params: { level }
      });

      if (!outcome.ok || (outcome.json && outcome.json.error)) {
        const title = !outcome.ok ? (outcome.errorTitle || 'Set Log Level Error') : ('JSON-RPC Error (' + outcome.json.error.code + ')');
        const code = !outcome.ok ? (outcome.errorCode || 'ERROR') : ('RPC ' + outcome.json.error.code);
        const msg = !outcome.ok ? (outcome.errorMessage || 'Failed to update log level') : outcome.json.error.message;
        showErrorPanel('mcp-logs', title, code, msg);
        logLevelSelectEl.value = currentLogLevel;
        return;
      }

      currentLogLevel = level;
      logLevelStatusEl.textContent = 'level: ' + level;
      logLevelStatusEl.className = level === 'warning' || level === 'error' || level === 'critical' || level === 'alert' || level === 'emergency'
        ? 'pill pill-amber'
        : 'pill pill-cyan';
    }

    function renderDiscoveredTools() {
      const parityEl = document.getElementById('stat-parity');
      const count = discoveredTools.length;
      parityEl.textContent = count + '/' + count + ' SYNCED';
      parityEl.style.color = 'var(--emerald)';
      document.getElementById('tools-count-badge').textContent = '(' + count + ')';

      // Populate CLI Command Runner tabs dynamically
      cliTabsEl.innerHTML = '';
      for (const tool of discoveredTools) {
        const cmdLabel = deriveCliCommandLabel(tool.name);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'seg-btn';
        btn.setAttribute('role', 'tab');
        btn.setAttribute('data-tool', tool.name);
        btn.setAttribute('data-cmd', cmdLabel);
        btn.textContent = cmdLabel;
        btn.addEventListener('click', () => {
          activeCliToolName = tool.name;
          updateActiveCliTabStyle();
          void runCliTab();
        });
        cliTabsEl.appendChild(btn);
      }

      if (!activeCliToolName || !getToolByName(activeCliToolName)) {
        activeCliToolName = discoveredTools[0] ? discoveredTools[0].name : '';
      }
      updateActiveCliTabStyle();

      // Populate MCP tool selector dynamically
      mcpSelectEl.innerHTML = '';
      for (const tool of discoveredTools) {
        const opt = document.createElement('option');
        opt.value = tool.name;
        opt.textContent = tool.name;
        mcpSelectEl.appendChild(opt);
      }

      if (!activeToolName || !getToolByName(activeToolName)) {
        activeToolName = discoveredTools[0] ? discoveredTools[0].name : '';
      }
      mcpSelectEl.value = activeToolName;
      renderToolForm(getToolByName(activeToolName));
    }

    function updateActiveCliTabStyle() {
      cliTabsEl.querySelectorAll('[data-tool]').forEach((btn) => {
        const isActive = btn.getAttribute('data-tool') === activeCliToolName;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
      });
    }

    function renderDiscoveredResources() {
      document.getElementById('resources-count-badge').textContent = '(' + discoveredResources.length + ')';
      mcpResourcesListEl.innerHTML = '';

      if (discoveredResources.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-note';
        empty.textContent = 'No MCP resources returned by resources/list.';
        mcpResourcesListEl.appendChild(empty);
        return;
      }

      for (const resource of discoveredResources) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'resource-item' + (resource.uri === activeResourceUri ? ' active' : '');
        btn.setAttribute('data-resource-uri', resource.uri);

        const head = document.createElement('div');
        head.className = 'resource-item-head';

        const uriSpan = document.createElement('span');
        uriSpan.className = 'resource-uri';
        uriSpan.textContent = resource.uri;

        const mimeSpan = document.createElement('span');
        mimeSpan.className = 'pill';
        mimeSpan.textContent = resource.mimeType || 'text/plain';

        head.appendChild(uriSpan);
        head.appendChild(mimeSpan);

        const nameDiv = document.createElement('div');
        nameDiv.style.fontWeight = '600';
        nameDiv.style.fontSize = '12.5px';
        nameDiv.textContent = resource.name || resource.uri;

        const descDiv = document.createElement('div');
        descDiv.className = 'form-desc';
        descDiv.textContent = resource.description || '';

        btn.appendChild(head);
        btn.appendChild(nameDiv);
        if (resource.description) btn.appendChild(descDiv);

        btn.addEventListener('click', () => {
          void readResource(resource.uri);
        });

        mcpResourcesListEl.appendChild(btn);
      }
    }

    function extractToolErrorMessage(resultObj) {
      if (!resultObj || !Array.isArray(resultObj.content) || resultObj.content.length === 0) {
        return 'Tool returned isError: true';
      }
      const firstText = resultObj.content.find((c) => c && typeof c.text === 'string');
      if (!firstText) return 'Tool returned isError: true';
      try {
        const parsed = JSON.parse(firstText.text);
        if (parsed && typeof parsed.summary === 'string') return parsed.summary;
        if (parsed && typeof parsed.error === 'string') return parsed.error;
      } catch {
        // fall through to raw text
      }
      return firstText.text;
    }

    async function sendMcp() {
      const started = performance.now();
      const usedEditorMode = editorMode;
      hideErrorPanel('mcp');
      if (mcpProgressStripEl) {
        mcpProgressStripEl.classList.add('hidden');
      }

      let payload;
      if (editorMode === 'form') {
        const tool = getToolByName(activeToolName);
        if (!tool) {
          showErrorPanel('mcp', 'No Tool Selected', 'CLIENT', 'Select a discovered MCP tool before executing.');
          return;
        }
        const rpcId = nextRpcId();
        payload = {
          jsonrpc: '2.0',
          id: rpcId,
          method: 'tools/call',
          params: {
            name: tool.name,
            arguments: buildArgumentsFromForm(tool),
            _meta: { progressToken: 'mc-' + rpcId }
          }
        };
        mcpReqEl.value = JSON.stringify(payload, null, 2);
        rawModified = false;
      } else {
        try {
          payload = JSON.parse(mcpReqEl.value);
        } catch (err) {
          mcpResStatusEl.className = 'pill pill-rose';
          mcpResStatusEl.textContent = 'INVALID JSON';
          showErrorPanel('mcp', 'Invalid JSON Payload', 'SYNTAX', err instanceof Error ? err.message : String(err));
          mcpResEl.textContent = '';
          return;
        }
        if (
          payload &&
          typeof payload === 'object' &&
          payload.method === 'tools/call' &&
          payload.params &&
          typeof payload.params === 'object' &&
          !Array.isArray(payload.params)
        ) {
          const existingMeta =
            payload.params._meta && typeof payload.params._meta === 'object' && !Array.isArray(payload.params._meta)
              ? payload.params._meta
              : {};
          if (existingMeta.progressToken === undefined) {
            payload.params._meta = { ...existingMeta, progressToken: 'mc-' + (payload.id ?? nextRpcId()) };
          }
        }
      }

      const outcome = await postMcp(payload, { stream: true });
      const elapsed = (performance.now() - started).toFixed(1) + 'ms';
      mcpLatencyEl.textContent = elapsed;

      const toolLabel =
        payload && payload.method === 'tools/call' && payload.params && typeof payload.params.name === 'string'
          ? payload.params.name
          : (payload && typeof payload.method === 'string' ? payload.method : 'rpc');

      if (!outcome.ok) {
        const statusLabel = outcome.errorCode || 'ERROR';
        mcpResStatusEl.className = 'pill pill-rose';
        mcpResStatusEl.textContent = statusLabel;
        showErrorPanel('mcp', outcome.errorTitle || 'MCP Request Error', statusLabel, outcome.errorMessage || 'Request failed');
        mcpResEl.textContent = outcome.json
          ? JSON.stringify(outcome.json, null, 2)
          : (outcome.rawText || '');
        recordRunHistory({
          id: runHistoryCounter++,
          timestamp: new Date().toISOString(),
          method: payload && payload.method ? payload.method : 'unknown',
          toolName: toolLabel,
          request: payload,
          response: outcome.json || outcome.rawText || outcome.errorMessage || 'Request failed',
          status: 'error',
          statusLabel,
          elapsedMs: elapsed,
          editorMode: usedEditorMode
        });
        return;
      }

      const json = outcome.json;
      mcpResEl.textContent = JSON.stringify(json, null, 2);

      if (json.error) {
        const codeLabel = 'RPC ' + json.error.code;
        mcpResStatusEl.className = 'pill pill-rose';
        mcpResStatusEl.textContent = codeLabel;
        showErrorPanel(
          'mcp',
          'JSON-RPC Error (' + json.error.code + ')',
          codeLabel,
          json.error.message || 'Unknown JSON-RPC error'
        );
        recordRunHistory({
          id: runHistoryCounter++,
          timestamp: new Date().toISOString(),
          method: payload && payload.method ? payload.method : 'unknown',
          toolName: toolLabel,
          request: payload,
          response: json,
          status: 'error',
          statusLabel: codeLabel,
          elapsedMs: elapsed,
          editorMode: usedEditorMode
        });
        return;
      }

      if (json.result && json.result.isError === true) {
        mcpResStatusEl.className = 'pill pill-rose';
        mcpResStatusEl.textContent = 'isError: true';
        showErrorPanel(
          'mcp',
          'Tool Execution Error',
          'isError',
          extractToolErrorMessage(json.result)
        );
        recordRunHistory({
          id: runHistoryCounter++,
          timestamp: new Date().toISOString(),
          method: payload && payload.method ? payload.method : 'unknown',
          toolName: toolLabel,
          request: payload,
          response: json,
          status: 'error',
          statusLabel: 'isError: true',
          elapsedMs: elapsed,
          editorMode: usedEditorMode
        });
        return;
      }

      const okLabel = IS_DEMO_MODE ? 'DEMO OK' : 'OK';
      mcpResStatusEl.className = IS_DEMO_MODE ? 'pill pill-amber' : 'pill pill-emerald';
      mcpResStatusEl.textContent = okLabel;
      recordRunHistory({
        id: runHistoryCounter++,
        timestamp: new Date().toISOString(),
        method: payload && payload.method ? payload.method : 'unknown',
        toolName: toolLabel,
        request: payload,
        response: json,
        status: IS_DEMO_MODE ? 'demo' : 'ok',
        statusLabel: okLabel,
        elapsedMs: elapsed,
        editorMode: usedEditorMode
      });
    }

    async function loadResourcesList() {
      hideErrorPanel('mcp-resource');
      const outcome = await postMcp({
        jsonrpc: '2.0',
        id: nextRpcId(),
        method: 'resources/list',
        params: {}
      });

      if (!outcome.ok) {
        showErrorPanel('mcp-resource', outcome.errorTitle || 'Resources Discovery Error', outcome.errorCode || 'ERROR', outcome.errorMessage || 'Failed to list resources');
        discoveredResources = [];
        renderDiscoveredResources();
        return;
      }

      if (outcome.json.error) {
        showErrorPanel('mcp-resource', 'JSON-RPC Error (' + outcome.json.error.code + ')', 'RPC ' + outcome.json.error.code, outcome.json.error.message);
        discoveredResources = [];
        renderDiscoveredResources();
        return;
      }

      discoveredResources = (outcome.json.result && Array.isArray(outcome.json.result.resources))
        ? outcome.json.result.resources
        : [];
      renderDiscoveredResources();
    }

    async function readResource(uri) {
      activeResourceUri = uri;
      renderDiscoveredResources();
      hideErrorPanel('mcp-resource');
      mcpResourceUriEl.textContent = uri;

      const started = performance.now();
      const outcome = await postMcp({
        jsonrpc: '2.0',
        id: nextRpcId(),
        method: 'resources/read',
        params: { uri }
      });
      mcpResourceLatencyEl.textContent = (performance.now() - started).toFixed(1) + 'ms';

      if (!outcome.ok) {
        mcpResourceMimeEl.className = 'pill pill-rose';
        mcpResourceMimeEl.textContent = outcome.errorCode || 'ERROR';
        showErrorPanel('mcp-resource', outcome.errorTitle || 'Resource Read Error', outcome.errorCode || 'ERROR', outcome.errorMessage || 'Failed to read resource');
        mcpResourceContentEl.textContent = outcome.json ? JSON.stringify(outcome.json, null, 2) : (outcome.rawText || '');
        return;
      }

      if (outcome.json.error) {
        mcpResourceMimeEl.className = 'pill pill-rose';
        mcpResourceMimeEl.textContent = 'RPC ' + outcome.json.error.code;
        showErrorPanel('mcp-resource', 'JSON-RPC Error (' + outcome.json.error.code + ')', 'RPC ' + outcome.json.error.code, outcome.json.error.message);
        mcpResourceContentEl.textContent = JSON.stringify(outcome.json, null, 2);
        return;
      }

      const contents = (outcome.json.result && Array.isArray(outcome.json.result.contents))
        ? outcome.json.result.contents
        : [];
      const first = contents[0];
      if (!first) {
        mcpResourceMimeEl.className = 'pill';
        mcpResourceMimeEl.textContent = 'empty';
        mcpResourceContentEl.textContent = JSON.stringify(outcome.json, null, 2);
        return;
      }

      mcpResourceMimeEl.className = 'pill pill-cyan';
      mcpResourceMimeEl.textContent = first.mimeType || 'text/plain';

      if (first.mimeType === 'application/json' && typeof first.text === 'string') {
        try {
          mcpResourceContentEl.textContent = JSON.stringify(JSON.parse(first.text), null, 2);
          return;
        } catch {
          // fall through to raw text
        }
      }
      mcpResourceContentEl.textContent = typeof first.text === 'string'
        ? first.text
        : JSON.stringify(first, null, 2);
    }

    async function discoverCapabilities() {
      const initRes = await postMcp({
        jsonrpc: '2.0',
        id: nextRpcId(),
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'super-cli-mission-control', version: '${CLI_VERSION}' }
        }
      });

      if (!initRes.ok || initRes.json.error) {
        const title = !initRes.ok ? (initRes.errorTitle || 'MCP Initialize Error') : ('JSON-RPC Error (' + initRes.json.error.code + ')');
        const code = !initRes.ok ? (initRes.errorCode || 'ERROR') : ('RPC ' + initRes.json.error.code);
        const msg = !initRes.ok ? (initRes.errorMessage || 'Failed to initialize MCP session') : initRes.json.error.message;
        setMcpStatusPill('error', 'MCP: error');
        const parityEl = document.getElementById('stat-parity');
        parityEl.textContent = 'ERROR';
        parityEl.style.color = 'var(--rose)';
        showErrorPanel('mcp', title, code, msg);
        return false;
      }

      const proto = initRes.json.result && initRes.json.result.protocolVersion;
      if (IS_DEMO_MODE) {
        setMcpStatusPill('demo', 'MCP: simulated demo');
      } else {
        setMcpStatusPill('ok', proto ? ('MCP stdio: ready (' + proto + ')') : 'MCP stdio: ready');
      }

      const [toolsRes, resourcesRes] = await Promise.all([
        postMcp({ jsonrpc: '2.0', id: nextRpcId(), method: 'tools/list', params: {} }),
        postMcp({ jsonrpc: '2.0', id: nextRpcId(), method: 'resources/list', params: {} })
      ]);

      if (!toolsRes.ok || toolsRes.json.error) {
        const title = !toolsRes.ok ? (toolsRes.errorTitle || 'tools/list Error') : ('JSON-RPC Error (' + toolsRes.json.error.code + ')');
        const code = !toolsRes.ok ? (toolsRes.errorCode || 'ERROR') : ('RPC ' + toolsRes.json.error.code);
        const msg = !toolsRes.ok ? (toolsRes.errorMessage || 'Failed to discover tools') : toolsRes.json.error.message;
        const parityEl = document.getElementById('stat-parity');
        parityEl.textContent = 'ERROR';
        parityEl.style.color = 'var(--rose)';
        showErrorPanel('mcp', title, code, msg);
        return false;
      }

      discoveredTools = (toolsRes.json.result && Array.isArray(toolsRes.json.result.tools))
        ? toolsRes.json.result.tools
        : [];
      renderDiscoveredTools();

      if (resourcesRes.ok && !resourcesRes.json.error) {
        discoveredResources = (resourcesRes.json.result && Array.isArray(resourcesRes.json.result.resources))
          ? resourcesRes.json.result.resources
          : [];
        renderDiscoveredResources();
      } else {
        const title = !resourcesRes.ok ? (resourcesRes.errorTitle || 'resources/list Error') : ('JSON-RPC Error (' + resourcesRes.json.error.code + ')');
        const code = !resourcesRes.ok ? (resourcesRes.errorCode || 'ERROR') : ('RPC ' + resourcesRes.json.error.code);
        const msg = !resourcesRes.ok ? (resourcesRes.errorMessage || 'Failed to discover resources') : resourcesRes.json.error.message;
        showErrorPanel('mcp-resource', title, code, msg);
      }

      return true;
    }

    async function refreshOverview() {
      const path = getWorkspace();
      const [statusOut, doctorOut, scanOut] = await Promise.all([
        runTool('super_status', {}),
        runTool('super_doctor', path ? { path } : {}),
        runTool('super_secret_scan', path ? { path } : {})
      ]);

      if (statusOut.ok && statusOut.payload && statusOut.payload.data) {
        const d = statusOut.payload.data;
        document.getElementById('stat-node').textContent = d.nodeVersion;
        document.getElementById('stat-platform').textContent = d.platform + '-' + d.arch;
        document.getElementById('stat-backend').textContent = d.backend;
        document.getElementById('backend-pill').textContent = d.backend;
      } else if (!statusOut.ok) {
        document.getElementById('stat-backend').textContent = 'ERROR';
        document.getElementById('stat-backend').style.color = 'var(--rose)';
      }

      const doctorBadge = document.getElementById('doctor-badge');
      const doctorList = document.getElementById('doctor-list');
      if (doctorOut.ok && doctorOut.payload && doctorOut.payload.data) {
        const checks = doctorOut.payload.data.checks || [];
        const passed = checks.filter((c) => c.ok).length;
        doctorBadge.textContent = passed + '/' + checks.length + ' checks passed';
        doctorBadge.className = 'pill ' + (doctorOut.payload.ok ? 'pill-emerald' : 'pill-rose');

        doctorList.innerHTML = checks.map((c) => (
          '<div class="check-row">' +
            '<span class="mono" style="color:' + (c.ok ? 'var(--emerald)' : 'var(--rose)') + '">' + (c.ok ? '✓ ' : '✕ ') + escapeHtmlClient(c.name) + '</span>' +
            '<span class="mono" style="color:var(--text-secondary)">' + escapeHtmlClient(c.detail) + '</span>' +
          '</div>'
        )).join('');
      } else if (!doctorOut.ok) {
        doctorBadge.textContent = doctorOut.errorCode || 'ERROR';
        doctorBadge.className = 'pill pill-rose';
        doctorList.innerHTML = '<div class="check-row"><span class="mono" style="color:var(--rose)">✕ ' + escapeHtmlClient(doctorOut.errorMessage || 'Doctor failed') + '</span></div>';
      }

      const scanBanner = document.getElementById('scan-banner');
      const scanPill = document.getElementById('scan-pill');
      if (scanOut.ok && scanOut.payload && scanOut.payload.data) {
        const findings = scanOut.payload.data.findings || [];
        document.getElementById('scan-files').textContent = scanOut.payload.data.filesScanned + ' files';
        document.getElementById('scan-findings-count').textContent = String(findings.length);
        if (scanOut.payload.ok) {
          scanBanner.className = 'scan-banner';
          document.getElementById('scan-status-title').textContent = '0 findings';
          document.getElementById('scan-status-sub').textContent = 'No leaked tokens or .env secrets detected';
          scanPill.className = 'pill pill-emerald';
          scanPill.textContent = 'CLEAN';
        } else {
          scanBanner.className = 'scan-banner flagged';
          document.getElementById('scan-status-title').textContent = findings.length + ' finding(s) flagged';
          document.getElementById('scan-status-sub').textContent = findings[0]
            ? (findings[0].file + ':' + findings[0].line + ' (' + findings[0].rule + ')')
            : 'Findings detected';
          scanPill.className = 'pill pill-rose';
          scanPill.textContent = 'ALERT';
        }
      } else if (!scanOut.ok) {
        scanBanner.className = 'scan-banner flagged';
        document.getElementById('scan-status-title').textContent = scanOut.errorTitle || 'Scan error';
        document.getElementById('scan-status-sub').textContent = scanOut.errorMessage || 'Unable to run secret scan';
        scanPill.className = 'pill pill-rose';
        scanPill.textContent = scanOut.errorCode || 'ERROR';
      }
    }

    async function runCliTab() {
      hideErrorPanel('cli');
      const tool = getToolByName(activeCliToolName);
      if (!tool) {
        cliOutputEl.textContent = 'No tools available.';
        return;
      }

      const cmdLabel = deriveCliCommandLabel(tool.name);
      const path = getWorkspace();
      const props = (tool.inputSchema && tool.inputSchema.properties) || {};
      const args = props.path && path ? { path } : {};

      const outcome = await runTool(tool.name, args);
      const header = '$ super ' + cmdLabel + (jsonMode ? ' --json' : '') + '\\n\\n';

      if (!outcome.ok) {
        showErrorPanel('cli', outcome.errorTitle || 'CLI Error', outcome.errorCode || 'ERROR', outcome.errorMessage || 'Command failed');
        cliOutputEl.textContent = header + 'Error: ' + (outcome.errorMessage || 'Request failed');
        return;
      }

      const result = outcome.payload;
      cliOutputEl.textContent = header + (jsonMode
        ? JSON.stringify(result, null, 2)
        : (result.summary + '\\n\\n' + JSON.stringify(result.data, null, 2)));
    }

    document.getElementById('json-toggle').addEventListener('click', (e) => {
      jsonMode = !jsonMode;
      e.currentTarget.classList.toggle('active', jsonMode);
      void runCliTab();
    });

    document.getElementById('inspector-tab-tools').addEventListener('click', () => {
      setInspectorTab('tools');
    });

    document.getElementById('inspector-tab-resources').addEventListener('click', () => {
      setInspectorTab('resources');
    });

    document.getElementById('inspector-tab-history').addEventListener('click', () => {
      setInspectorTab('history');
    });

    document.getElementById('inspector-tab-logs').addEventListener('click', () => {
      setInspectorTab('logs');
    });

    document.getElementById('inspector-tab-protocol').addEventListener('click', () => {
      setInspectorTab('protocol');
    });

    document.getElementById('history-mode-detail-btn').addEventListener('click', () => {
      setHistoryViewMode('detail');
    });

    document.getElementById('history-mode-diff-btn').addEventListener('click', () => {
      setHistoryViewMode('diff');
    });

    historyDiffLeftEl.addEventListener('change', () => {
      diffLeftId = Number(historyDiffLeftEl.value) || null;
      setHistoryViewMode('diff');
    });

    historyDiffRightEl.addEventListener('change', () => {
      diffRightId = Number(historyDiffRightEl.value) || null;
      setHistoryViewMode('diff');
    });

    document.getElementById('clear-history-btn').addEventListener('click', () => {
      runHistory = [];
      selectedHistoryId = null;
      diffLeftId = null;
      diffRightId = null;
      document.getElementById('history-count-badge').textContent = '(0)';
      renderHistoryView();
    });

    logLevelSelectEl.addEventListener('change', () => {
      void setServerLogLevel(logLevelSelectEl.value);
    });

    document.getElementById('clear-logs-btn').addEventListener('click', () => {
      liveLogs = [];
      document.getElementById('logs-count-badge').textContent = '(0)';
      renderLogsList();
    });

    protocolFilterSelectEl.addEventListener('change', () => {
      protocolFilter = protocolFilterSelectEl.value;
      renderProtocolFrames();
    });

    document.getElementById('clear-protocol-btn').addEventListener('click', () => {
      protocolFrames = [];
      document.getElementById('protocol-count-badge').textContent = '(0)';
      renderProtocolFrames();
    });

    document.getElementById('mode-form-btn').addEventListener('click', () => {
      setEditorMode('form');
    });

    document.getElementById('mode-raw-btn').addEventListener('click', () => {
      setEditorMode('raw');
    });

    mcpReqEl.addEventListener('input', () => {
      rawModified = true;
    });

    mcpSelectEl.addEventListener('change', () => {
      activeToolName = mcpSelectEl.value;
      renderToolForm(getToolByName(activeToolName));
    });

    mcpFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      void sendMcp();
    });

    document.getElementById('send-mcp-btn').addEventListener('click', () => {
      void sendMcp();
    });

    document.getElementById('refresh-resources-btn').addEventListener('click', () => {
      void loadResourcesList();
    });

    document.getElementById('run-all-btn').addEventListener('click', async () => {
      await refreshOverview();
      await runCliTab();
      if (activeInspectorTab === 'tools') {
        await sendMcp();
      } else if (activeResourceUri) {
        await readResource(activeResourceUri);
      }
    });

    async function bootstrap() {
      const discovered = await discoverCapabilities();
      await refreshOverview();
      if (discovered && discoveredTools.length > 0) {
        await runCliTab();
        await sendMcp();
      }
    }

    void bootstrap();
  </script>
</body>
</html>`;
}
