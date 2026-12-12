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
      return {
        ok: false,
        summary: 'Unknown demo tool: ' + tool,
        data: { tool, args: safeArgs }
      };
    }

    async function simulateDemoMcp(payload) {
      const id = payload && Object.prototype.hasOwnProperty.call(payload, 'id') ? payload.id : null;
      const method = payload && payload.method;
      const params = (payload && payload.params) || {};

      if (!payload || payload.jsonrpc !== '2.0' || typeof method !== 'string') {
        return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } };
      }
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: '${cliName}', version: '${cliVersion}' }
          }
        };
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
        const toolResult = simulateDemoTool(toolName, params.arguments || {});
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
        <div class="console-bar">
          <span style="font-weight: 600;">MCP JSON-RPC 2.0 Inspector</span>
          <div class="seg-group" role="tablist" aria-label="Inspector sections">
            <button id="inspector-tab-tools" type="button" class="seg-btn active" role="tab" aria-selected="true" data-inspector-tab="tools">Tools <span id="tools-count-badge">(0)</span></button>
            <button id="inspector-tab-resources" type="button" class="seg-btn" role="tab" aria-selected="false" data-inspector-tab="resources">Resources <span id="resources-count-badge">(0)</span></button>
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
      </div>
    </section>
  </main>

  <script>
    const MISSION_CONTROL_MODE = ${serializeForScript(mode)};
    const IS_DEMO_MODE = MISSION_CONTROL_MODE === 'demo';
    ${demoScriptBlock}

    const VIEW_STATE_STORAGE_KEY = 'super-cli.mission-control.view-state.v1';
    const DEFAULT_FETCH_TIMEOUT_MS = 15000;
    const SENSITIVE_FIELD_RE = /(secret|token|password|passwd|apikey|api_key|auth|credential|private_key|privatekey)/i;

    let rpcIdCounter = 1;
    let discoveredTools = [];
    let discoveredResources = [];
    let activeToolName = '';
    let activeCliToolName = '';
    let activeInspectorTab = 'tools';
    let editorMode = 'form';
    let jsonMode = false;
    let formStateByTool = Object.create(null);
    let userEditedPathByTool = Object.create(null);
    let rawModified = false;
    let activeResourceUri = '';

    const asyncFlows = {
      sendMcp: { controller: null, seq: 0 },
      loadResourcesList: { controller: null, seq: 0 },
      readResource: { controller: null, seq: 0 },
      refreshOverview: { controller: null, seq: 0 },
      runCliTab: { controller: null, seq: 0 }
    };

    function beginAsyncFlow(flowName) {
      const flow = asyncFlows[flowName];
      if (flow.controller) {
        flow.controller.abort();
      }
      const controller = new AbortController();
      flow.controller = controller;
      flow.seq += 1;
      const seq = flow.seq;
      return {
        signal: controller.signal,
        seq,
        isCurrent: () => flow.seq === seq && !controller.signal.aborted,
        finish: () => {
          if (flow.controller === controller) {
            flow.controller = null;
          }
        }
      };
    }

    function createTimeoutFetchSignal(externalSignal, timeoutMs) {
      const effectiveTimeout =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? timeoutMs
          : DEFAULT_FETCH_TIMEOUT_MS;
      const controller = new AbortController();
      let timedOut = false;

      const onExternalAbort = () => {
        controller.abort();
      };

      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, effectiveTimeout);

      return {
        signal: controller.signal,
        timeoutMs: effectiveTimeout,
        isTimedOut: () => timedOut,
        cleanup: () => {
          clearTimeout(timer);
          if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort);
          }
        }
      };
    }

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

    function sanitizeFormStateForStorage() {
      const safe = {};
      for (const [toolName, toolState] of Object.entries(formStateByTool)) {
        if (!toolState || typeof toolState !== 'object') continue;
        const cleanFields = {};
        for (const [fieldKey, fieldVal] of Object.entries(toolState)) {
          if (SENSITIVE_FIELD_RE.test(fieldKey)) continue;
          if (typeof fieldVal === 'string' || typeof fieldVal === 'boolean' || typeof fieldVal === 'number') {
            cleanFields[fieldKey] = fieldVal;
          }
        }
        safe[toolName] = cleanFields;
      }
      return safe;
    }

    function persistViewState() {
      const workspace = getWorkspace();
      const snapshot = {
        activeToolName,
        activeCliToolName,
        activeInspectorTab,
        editorMode,
        jsonMode: Boolean(jsonMode),
        activeResourceUri,
        workspace,
        formStateByTool: sanitizeFormStateForStorage(),
        userEditedPathByTool: { ...userEditedPathByTool }
      };

      try {
        window.sessionStorage.setItem(VIEW_STATE_STORAGE_KEY, JSON.stringify(snapshot));
      } catch {
        // Ignore storage errors in restricted browser contexts.
      }

      try {
        const params = new URLSearchParams();
        if (activeInspectorTab) params.set('tab', activeInspectorTab);
        if (editorMode) params.set('editor', editorMode);
        if (activeToolName) params.set('tool', activeToolName);
        if (activeCliToolName) params.set('cliTool', activeCliToolName);
        if (jsonMode) params.set('json', '1');
        if (activeResourceUri) params.set('resource', activeResourceUri);
        if (workspace) params.set('workspace', workspace);
        const nextHash = '#' + params.toString();
        if (window.location.hash !== nextHash) {
          if (window.history && typeof window.history.replaceState === 'function') {
            window.history.replaceState(null, '', nextHash);
          } else {
            window.location.hash = nextHash;
          }
        }
      } catch {
        // Ignore hash update errors.
      }
    }

    function restoreViewState() {
      let stored = null;
      try {
        const raw = window.sessionStorage.getItem(VIEW_STATE_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            stored = parsed;
          }
        }
      } catch {
        stored = null;
      }

      if (stored) {
        if (typeof stored.activeToolName === 'string') activeToolName = stored.activeToolName;
        if (typeof stored.activeCliToolName === 'string') activeCliToolName = stored.activeCliToolName;
        if (stored.activeInspectorTab === 'tools' || stored.activeInspectorTab === 'resources') {
          activeInspectorTab = stored.activeInspectorTab;
        }
        if (stored.editorMode === 'form' || stored.editorMode === 'raw') {
          editorMode = stored.editorMode;
        }
        if (typeof stored.jsonMode === 'boolean') jsonMode = stored.jsonMode;
        if (typeof stored.activeResourceUri === 'string') activeResourceUri = stored.activeResourceUri;
        if (typeof stored.workspace === 'string' && stored.workspace.trim()) {
          workspaceEl.value = stored.workspace.trim();
        }
        if (stored.userEditedPathByTool && typeof stored.userEditedPathByTool === 'object') {
          for (const [toolName, edited] of Object.entries(stored.userEditedPathByTool)) {
            if (edited === true) userEditedPathByTool[toolName] = true;
          }
        }
        if (stored.formStateByTool && typeof stored.formStateByTool === 'object') {
          for (const [toolName, fields] of Object.entries(stored.formStateByTool)) {
            if (!fields || typeof fields !== 'object') continue;
            const restoredFields = Object.create(null);
            for (const [k, v] of Object.entries(fields)) {
              if (SENSITIVE_FIELD_RE.test(k)) continue;
              restoredFields[k] = v;
            }
            formStateByTool[toolName] = restoredFields;
          }
        }
      }

      try {
        const rawHash = window.location.hash ? window.location.hash.replace(/^#/, '') : '';
        if (rawHash) {
          const params = new URLSearchParams(rawHash);
          const hashTab = params.get('tab');
          if (hashTab === 'tools' || hashTab === 'resources') activeInspectorTab = hashTab;
          const hashEditor = params.get('editor');
          if (hashEditor === 'form' || hashEditor === 'raw') editorMode = hashEditor;
          const hashTool = params.get('tool');
          if (hashTool) activeToolName = hashTool;
          const hashCliTool = params.get('cliTool');
          if (hashCliTool) activeCliToolName = hashCliTool;
          if (params.has('json')) {
            jsonMode = params.get('json') === '1' || params.get('json') === 'true';
          }
          const hashResource = params.get('resource');
          if (hashResource) activeResourceUri = hashResource;
          const hashWorkspace = params.get('workspace');
          if (hashWorkspace && hashWorkspace.trim()) {
            workspaceEl.value = hashWorkspace.trim();
          }
        }
      } catch {
        // Ignore malformed hash parameters.
      }

      // Sync unedited cached path fields to the restored workspace path.
      const restoredWs = getWorkspace();
      for (const [toolName, state] of Object.entries(formStateByTool)) {
        if (!state || !Object.prototype.hasOwnProperty.call(state, 'path')) continue;
        if (!userEditedPathByTool[toolName]) {
          state.path = restoredWs;
        }
      }

      const jsonToggleEl = document.getElementById('json-toggle');
      if (jsonToggleEl) {
        jsonToggleEl.classList.toggle('active', jsonMode);
      }
      setEditorMode(editorMode, true);
      setInspectorTab(activeInspectorTab, true);
    }

    function syncWorkspacePathToForms() {
      const ws = getWorkspace();
      for (const [toolName, state] of Object.entries(formStateByTool)) {
        if (!state || !Object.prototype.hasOwnProperty.call(state, 'path')) continue;
        if (userEditedPathByTool[toolName]) continue;
        state.path = ws;
      }
      const activeTool = getToolByName(activeToolName);
      if (activeTool && !userEditedPathByTool[activeTool.name]) {
        const pathInput = mcpFormEl.querySelector('input[data-arg-name="path"]');
        if (pathInput) {
          pathInput.value = ws;
          pathInput.placeholder = ws || 'Optional path';
        }
        if (!rawModified) {
          syncRawEditorFromForm();
        }
      }
      persistViewState();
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

    async function postMcp(payload, options) {
      const opts = options || {};
      if (opts.signal && opts.signal.aborted) {
        return {
          ok: false,
          httpStatus: 0,
          aborted: true,
          errorKind: 'aborted',
          errorTitle: 'Request Cancelled',
          errorCode: 'ABORTED',
          errorMessage: 'Request was cancelled'
        };
      }

      if (IS_DEMO_MODE) {
        const json = await simulateDemoMcp(payload);
        if (opts.signal && opts.signal.aborted) {
          return {
            ok: false,
            httpStatus: 0,
            aborted: true,
            errorKind: 'aborted',
            errorTitle: 'Request Cancelled',
            errorCode: 'ABORTED',
            errorMessage: 'Request was cancelled'
          };
        }
        return { ok: true, httpStatus: 200, json };
      }

      const guard = createTimeoutFetchSignal(opts.signal, opts.timeoutMs);
      let res;
      try {
        res = await fetch('/api/mcp', {
          method: 'POST',
          headers: buildApiHeaders(),
          body: JSON.stringify(payload),
          signal: guard.signal
        });
      } catch (err) {
        const timedOut = guard.isTimedOut();
        guard.cleanup();
        if (timedOut) {
          return {
            ok: false,
            httpStatus: 0,
            timedOut: true,
            errorKind: 'timeout',
            errorTitle: 'Request Timeout',
            errorCode: 'TIMEOUT',
            errorMessage: 'MCP request timed out after ' + guard.timeoutMs + 'ms'
          };
        }
        if ((opts.signal && opts.signal.aborted) || (err && err.name === 'AbortError')) {
          return {
            ok: false,
            httpStatus: 0,
            aborted: true,
            errorKind: 'aborted',
            errorTitle: 'Request Cancelled',
            errorCode: 'ABORTED',
            errorMessage: 'Request was cancelled'
          };
        }
        return {
          ok: false,
          httpStatus: 0,
          errorKind: 'network',
          errorTitle: 'Network Error',
          errorCode: 'NETWORK',
          errorMessage: err instanceof Error ? err.message : String(err)
        };
      }

      let rawText;
      try {
        rawText = await res.text();
      } catch (err) {
        const timedOut = guard.isTimedOut();
        guard.cleanup();
        if (timedOut) {
          return {
            ok: false,
            httpStatus: 0,
            timedOut: true,
            errorKind: 'timeout',
            errorTitle: 'Request Timeout',
            errorCode: 'TIMEOUT',
            errorMessage: 'MCP response timed out after ' + guard.timeoutMs + 'ms'
          };
        }
        if ((opts.signal && opts.signal.aborted) || (err && err.name === 'AbortError')) {
          return {
            ok: false,
            httpStatus: 0,
            aborted: true,
            errorKind: 'aborted',
            errorTitle: 'Request Cancelled',
            errorCode: 'ABORTED',
            errorMessage: 'Request was cancelled'
          };
        }
        return {
          ok: false,
          httpStatus: 0,
          errorKind: 'network',
          errorTitle: 'Network Error',
          errorCode: 'NETWORK',
          errorMessage: err instanceof Error ? err.message : String(err)
        };
      } finally {
        guard.cleanup();
      }

      let parsed = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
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

    async function runTool(tool, args, options) {
      const opts = options || {};
      if (opts.signal && opts.signal.aborted) {
        return {
          ok: false,
          aborted: true,
          errorTitle: 'Request Cancelled',
          errorCode: 'ABORTED',
          errorMessage: 'Request was cancelled'
        };
      }

      if (IS_DEMO_MODE) {
        return { ok: true, payload: simulateDemoTool(tool, args) };
      }

      const guard = createTimeoutFetchSignal(opts.signal, opts.timeoutMs);
      try {
        const res = await fetch('/api/run', {
          method: 'POST',
          headers: buildApiHeaders(),
          body: JSON.stringify({ tool, arguments: args }),
          signal: guard.signal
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
        if (guard.isTimedOut()) {
          return {
            ok: false,
            timedOut: true,
            errorTitle: 'Request Timeout',
            errorCode: 'TIMEOUT',
            errorMessage: 'Tool request timed out after ' + guard.timeoutMs + 'ms'
          };
        }
        if ((opts.signal && opts.signal.aborted) || (err && err.name === 'AbortError')) {
          return {
            ok: false,
            aborted: true,
            errorTitle: 'Request Cancelled',
            errorCode: 'ABORTED',
            errorMessage: 'Request was cancelled'
          };
        }
        return {
          ok: false,
          errorTitle: 'Network Error',
          errorCode: 'NETWORK',
          errorMessage: err instanceof Error ? err.message : String(err)
        };
      } finally {
        guard.cleanup();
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
      const defaults = getDefaultFormState(tool);
      if (!formStateByTool[tool.name]) {
        formStateByTool[tool.name] = defaults;
      } else {
        for (const [k, v] of Object.entries(defaults)) {
          if (!Object.prototype.hasOwnProperty.call(formStateByTool[tool.name], k)) {
            formStateByTool[tool.name][k] = v;
          }
        }
        if (
          Object.prototype.hasOwnProperty.call(defaults, 'path') &&
          !userEditedPathByTool[tool.name]
        ) {
          formStateByTool[tool.name].path = getWorkspace();
        }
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
            persistViewState();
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
            if (propName === 'path') {
              userEditedPathByTool[tool.name] = true;
            }
            syncRawEditorFromForm();
            persistViewState();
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
              if (k === 'path' && String(v) !== getWorkspace()) {
                userEditedPathByTool[tool.name] = true;
              }
            }
            formStateByTool[tool.name] = nextState;
            renderToolForm(tool);
            mcpReqEl.value = JSON.stringify(parsed, null, 2);
            persistViewState();
          }
        }
      } catch {
        // Leave raw editor untouched while user is typing invalid JSON.
      }
    }

    function setEditorMode(nextMode, skipPersist) {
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
      if (!skipPersist) persistViewState();
    }

    function setInspectorTab(tab, skipPersist) {
      activeInspectorTab = tab;
      const toolsBtn = document.getElementById('inspector-tab-tools');
      const resBtn = document.getElementById('inspector-tab-resources');
      const toolsView = document.getElementById('inspector-tools-view');
      const resView = document.getElementById('inspector-resources-view');

      toolsBtn.classList.toggle('active', tab === 'tools');
      toolsBtn.setAttribute('aria-selected', String(tab === 'tools'));
      resBtn.classList.toggle('active', tab === 'resources');
      resBtn.setAttribute('aria-selected', String(tab === 'resources'));

      toolsView.classList.toggle('hidden', tab !== 'tools');
      resView.classList.toggle('hidden', tab !== 'resources');

      if (!skipPersist) persistViewState();

      if (tab === 'resources' && discoveredResources.length > 0 && !activeResourceUri) {
        void readResource(discoveredResources[0].uri);
      }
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
          persistViewState();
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
      const req = beginAsyncFlow('sendMcp');
      const started = performance.now();
      hideErrorPanel('mcp');

      try {
        let payload;
        if (editorMode === 'form') {
          const tool = getToolByName(activeToolName);
          if (!tool) {
            showErrorPanel('mcp', 'No Tool Selected', 'CLIENT', 'Select a discovered MCP tool before executing.');
            return;
          }
          payload = {
            jsonrpc: '2.0',
            id: nextRpcId(),
            method: 'tools/call',
            params: {
              name: tool.name,
              arguments: buildArgumentsFromForm(tool)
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
        }

        const outcome = await postMcp(payload, { signal: req.signal });
        if (!req.isCurrent() || outcome.aborted) {
          return;
        }

        const elapsed = (performance.now() - started).toFixed(1) + 'ms';
        mcpLatencyEl.textContent = elapsed;

        if (!outcome.ok) {
          mcpResStatusEl.className = 'pill pill-rose';
          mcpResStatusEl.textContent = outcome.errorCode || 'ERROR';
          showErrorPanel('mcp', outcome.errorTitle || 'MCP Request Error', outcome.errorCode || 'ERROR', outcome.errorMessage || 'Request failed');
          mcpResEl.textContent = outcome.json
            ? JSON.stringify(outcome.json, null, 2)
            : (outcome.rawText || '');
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
          return;
        }

        mcpResStatusEl.className = IS_DEMO_MODE ? 'pill pill-amber' : 'pill pill-emerald';
        mcpResStatusEl.textContent = IS_DEMO_MODE ? 'DEMO OK' : 'OK';
      } finally {
        req.finish();
      }
    }

    async function loadResourcesList() {
      const req = beginAsyncFlow('loadResourcesList');
      hideErrorPanel('mcp-resource');
      try {
        const outcome = await postMcp({
          jsonrpc: '2.0',
          id: nextRpcId(),
          method: 'resources/list',
          params: {}
        }, { signal: req.signal });

        if (!req.isCurrent() || outcome.aborted) {
          return;
        }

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
      } finally {
        req.finish();
      }
    }

    async function readResource(uri) {
      const req = beginAsyncFlow('readResource');
      activeResourceUri = uri;
      persistViewState();
      renderDiscoveredResources();
      hideErrorPanel('mcp-resource');
      mcpResourceUriEl.textContent = uri;

      const started = performance.now();
      try {
        const outcome = await postMcp({
          jsonrpc: '2.0',
          id: nextRpcId(),
          method: 'resources/read',
          params: { uri }
        }, { signal: req.signal });

        if (!req.isCurrent() || outcome.aborted) {
          return;
        }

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
      } finally {
        req.finish();
      }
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
      const req = beginAsyncFlow('refreshOverview');
      const path = getWorkspace();
      try {
        const [statusOut, doctorOut, scanOut] = await Promise.all([
          runTool('super_status', {}, { signal: req.signal }),
          runTool('super_doctor', path ? { path } : {}, { signal: req.signal }),
          runTool('super_secret_scan', path ? { path } : {}, { signal: req.signal })
        ]);

        if (!req.isCurrent() || statusOut.aborted || doctorOut.aborted || scanOut.aborted) {
          return;
        }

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
      } finally {
        req.finish();
      }
    }

    async function runCliTab() {
      const req = beginAsyncFlow('runCliTab');
      hideErrorPanel('cli');
      try {
        const tool = getToolByName(activeCliToolName);
        if (!tool) {
          cliOutputEl.textContent = 'No tools available.';
          return;
        }

        const cmdLabel = deriveCliCommandLabel(tool.name);
        const path = getWorkspace();
        const props = (tool.inputSchema && tool.inputSchema.properties) || {};
        const args = props.path && path ? { path } : {};

        const outcome = await runTool(tool.name, args, { signal: req.signal });
        if (!req.isCurrent() || outcome.aborted) {
          return;
        }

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
      } finally {
        req.finish();
      }
    }

    workspaceEl.addEventListener('input', syncWorkspacePathToForms);
    workspaceEl.addEventListener('change', syncWorkspacePathToForms);

    document.getElementById('json-toggle').addEventListener('click', (e) => {
      jsonMode = !jsonMode;
      e.currentTarget.classList.toggle('active', jsonMode);
      persistViewState();
      void runCliTab();
    });

    document.getElementById('inspector-tab-tools').addEventListener('click', () => {
      setInspectorTab('tools');
    });

    document.getElementById('inspector-tab-resources').addEventListener('click', () => {
      setInspectorTab('resources');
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
      persistViewState();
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
      restoreViewState();
      const discovered = await discoverCapabilities();
      await refreshOverview();
      if (discovered && discoveredTools.length > 0) {
        await runCliTab();
        if (activeInspectorTab === 'resources') {
          const targetUri =
            discoveredResources.some((r) => r.uri === activeResourceUri)
              ? activeResourceUri
              : (discoveredResources[0] ? discoveredResources[0].uri : '');
          if (targetUri) {
            await readResource(targetUri);
          }
        } else {
          await sendMcp();
        }
      }
    }

    void bootstrap();
  </script>
</body>
</html>`;
}
