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
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="super-csrf-token" content="${safeCsrfToken}" />
  <title>${safeTitle} — Mission Control &amp; MCP Inspector</title>
  <meta name="color-scheme" content="light dark" />
  <meta name="theme-color" content="#08872b" />
  <meta name="description" content="Super CLI Mission Control &amp; MCP JSON-RPC 2.0 Inspector for superhypersource/super-cli." />
  <link rel="canonical" href="https://superhypersource.github.io/super-cli/" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${safeTitle} — Mission Control &amp; MCP Inspector" />
  <meta property="og:description" content="Inspect runtime status, Manifesto doctor checks, secret scans, and live MCP JSON-RPC 2.0 calls." />
  <meta property="og:url" content="https://superhypersource.github.io/super-cli/" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23000000'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-family='monospace' font-weight='700' font-size='14' fill='%235fed83'%3ES%3E_%3C/text%3E%3C/svg%3E" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&family=Mona+Sans:wght@400;450;500;550;600&display=swap" rel="stylesheet" />
  <script>
    (function () {
      try {
        var stored = localStorage.getItem('super-cli-theme');
        var preferred =
          stored === 'dark' || stored === 'light'
            ? stored
            : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        document.documentElement.setAttribute('data-theme', preferred);
      } catch {
        document.documentElement.setAttribute('data-theme', 'light');
      }
    })();
  </script>
  <style>
${SYNCED_TOKENS_CSS}

    /* GitHub Design Language Tokens (https://getdesign.md/github/design-md) */
    :root,
    [data-theme="light"] {
      --gh-canvas: #ffffff;
      --gh-surface-soft: #f2f5f3;
      --gh-grid-line: #e7ebe9;
      --gh-control-fill: #f0f0f0;
      --gh-control-fill-hover: #e5e9e6;
      --gh-hairline: #d2d9d4;
      --gh-hairline-soft: #e4ebe6;
      --gh-hairline-strong: #b6bfb8;
      --gh-ink: #000000;
      --gh-ink-body: #1f2328;
      --gh-ink-muted: #58635b;

      --gh-green: #08872b;
      --gh-green-hover: #067324;
      --gh-on-primary: #ffffff;
      --gh-green-rule: #0d6731;
      --gh-green-soft: #e9f6ec;
      --gh-green-border: #a7dbb5;

      --gh-link: #0055d5;

      --gh-warn-bg: #fff8e6;
      --gh-warn-border: #d4a72c;
      --gh-warn-ink: #7a4f01;

      --gh-err-bg: #ffebe9;
      --gh-err-border: #e5938e;
      --gh-err-ink: #b91c1c;

      --gh-focus-ring: #08872b;

      --bg-void: var(--gh-canvas);
      --bg-card: var(--gh-canvas);
      --bg-elevated: var(--gh-surface-soft);
      --border: var(--gh-hairline);
      --emerald: var(--gh-green-rule);
      --emerald-soft: var(--gh-green-soft);
      --cyan: var(--gh-ink-muted);
      --cyan-soft: var(--gh-control-fill);
      --amber: var(--gh-warn-ink);
      --amber-soft: var(--gh-warn-bg);
      --rose: var(--gh-err-ink);
      --rose-soft: var(--gh-err-bg);
      --text: var(--gh-ink-body);
      --text-secondary: var(--gh-ink-muted);
      --text-muted: var(--gh-ink-muted);
      --font-sans: 'Mona Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      --font-mono: 'Mona Sans Mono', 'JetBrains Mono', 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    [data-theme="dark"] {
      --gh-canvas: #000000;
      --gh-surface-soft: #0f1511;
      --gh-grid-line: #191f1b;
      --gh-control-fill: #1f1f1f;
      --gh-control-fill-hover: #2a2f2c;
      --gh-hairline: #191f1b;
      --gh-hairline-soft: #191f1b;
      --gh-hairline-strong: #353d37;
      --gh-ink: #ffffff;
      --gh-ink-body: #f0f6fc;
      --gh-ink-muted: #a4aea6;

      --gh-green: #08872b;
      --gh-green-hover: #0a9d33;
      --gh-on-primary: #ffffff;
      --gh-green-rule: #5fed83;
      --gh-green-soft: #0d2214;
      --gh-green-border: #1e4d2b;

      --gh-link: #a2daff;

      --gh-warn-bg: #221a06;
      --gh-warn-border: #6c510a;
      --gh-warn-ink: #f5cc62;

      --gh-err-bg: #260d0e;
      --gh-err-border: #6e2629;
      --gh-err-ink: #ff8e88;

      --gh-focus-ring: #5fed83;

      --bg-void: var(--gh-canvas);
      --bg-card: var(--gh-surface-soft);
      --bg-elevated: var(--gh-control-fill);
      --border: var(--gh-hairline-strong);
      --emerald: var(--gh-green-rule);
      --emerald-soft: var(--gh-green-soft);
      --cyan: var(--gh-ink-muted);
      --cyan-soft: var(--gh-control-fill);
      --amber: var(--gh-warn-ink);
      --amber-soft: var(--gh-warn-bg);
      --rose: var(--gh-err-ink);
      --rose-soft: var(--gh-err-bg);
      --text: var(--gh-ink-body);
      --text-secondary: var(--gh-ink-muted);
      --text-muted: var(--gh-ink-muted);
      --font-sans: 'Mona Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      --font-mono: 'Mona Sans Mono', 'JetBrains Mono', 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

    *, *::before, *::after { box-sizing: border-box; }

    html, body {
      margin: 0;
      padding: 0;
      min-height: 100vh;
      background: var(--gh-canvas);
      color: var(--gh-ink-body);
      font-family: var(--font-sans);
      font-weight: 400;
      font-size: 13.5px;
      line-height: 1.5;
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

    :focus-visible {
      outline: 2px solid var(--gh-focus-ring);
      outline-offset: 2px;
    }

    .mono {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
    }

    .hidden {
      display: none !important;
    }

    .eyebrow-cursor {
      color: var(--gh-green-rule);
      font-family: var(--font-mono);
      font-weight: 600;
      margin-right: 4px;
    }

    .gh-link {
      color: var(--gh-link);
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 500;
      text-decoration: none;
      white-space: nowrap;
    }

    .gh-link:hover {
      text-decoration: underline;
    }

    /* Top Navigation Bar (flat 0px hairline band with 2px green rule) */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      background: var(--gh-canvas);
      border-top: 2px solid var(--gh-green-rule);
      border-bottom: 1px solid var(--gh-hairline);
      padding: 10px 20px;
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
      width: 34px;
      height: 34px;
      border-radius: 12px;
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--gh-green-rule);
      font-family: var(--font-mono);
      font-weight: 600;
      font-size: 12px;
    }

    .brand-title {
      font-weight: 480;
      font-size: 17px;
      color: var(--gh-ink);
      letter-spacing: -0.02em;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 10px;
      border-radius: 9999px;
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--gh-ink-muted);
      white-space: nowrap;
    }

    .pill-emerald {
      background: var(--gh-green-soft);
      border-color: var(--gh-green-border);
      color: var(--gh-green-rule);
    }

    .pill-cyan {
      background: var(--gh-control-fill);
      border-color: var(--gh-hairline-strong);
      color: var(--gh-ink-body);
    }

    .pill-amber {
      background: var(--gh-warn-bg);
      border-color: var(--gh-warn-border);
      color: var(--gh-warn-ink);
    }

    .pill-rose {
      background: var(--gh-err-bg);
      border-color: var(--gh-err-border);
      color: var(--gh-err-ink);
    }

    .dot-pulse {
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      background: var(--gh-green-rule);
    }

    .dot-amber {
      background: var(--gh-warn-ink);
    }

    .dot-rose {
      background: var(--gh-err-ink);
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
      height: 34px;
      padding: 0 10px 0 32px;
      border-radius: 6px;
      background: var(--gh-canvas);
      border: 1px solid var(--gh-hairline-strong);
      color: var(--gh-ink);
      font-family: var(--font-mono);
      font-size: 12px;
      transition: border-color 0.12s ease;
    }

    .workspace-input:focus {
      border-color: var(--gh-green-rule);
    }

    .workspace-icon {
      position: absolute;
      left: 10px;
      color: var(--gh-ink-muted);
      pointer-events: none;
    }

    .topbar-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .theme-toggle {
      height: 30px;
      padding: 0 12px;
      border-radius: 9999px;
      background: var(--gh-control-fill);
      border: 1px solid var(--gh-hairline-strong);
      color: var(--gh-ink-body);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      transition: background-color 0.12s ease, color 0.12s ease;
    }

    .theme-toggle:hover {
      background: var(--gh-control-fill-hover);
      color: var(--gh-ink);
    }

    .btn-primary {
      height: 34px;
      padding: 0 14px;
      border-radius: 6px;
      background: var(--gh-green);
      color: var(--gh-on-primary);
      font-weight: 550;
      font-size: 12.5px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: background-color 0.12s ease;
      white-space: nowrap;
    }

    .btn-primary:hover {
      background: var(--gh-green-hover);
    }

    .btn-primary:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .btn-secondary {
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      background: var(--gh-control-fill);
      border: 1px solid var(--gh-hairline-strong);
      color: var(--gh-ink-body);
      font-size: 11.5px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
      white-space: nowrap;
    }

    .btn-secondary:hover {
      background: var(--gh-control-fill-hover);
      color: var(--gh-ink);
    }

    .btn-secondary.active {
      background: var(--gh-green-soft);
      border-color: var(--gh-green-border);
      color: var(--gh-green-rule);
    }

    /* Main Hairline Grid Layout */
    .main {
      max-width: 1560px;
      margin: 0 auto;
      padding: 0;
      display: flex;
      flex-direction: column;
      border-left: 1px solid var(--gh-grid-line);
      border-right: 1px solid var(--gh-grid-line);
      min-height: calc(100vh - 57px);
    }

    .bento-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      border-bottom: 1px solid var(--gh-hairline);
    }

    .card {
      background: var(--gh-canvas);
      border-radius: 0px;
      padding: 16px 20px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      border-right: 1px solid var(--gh-grid-line);
    }

    .card:last-child {
      border-right: none;
    }

    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--gh-hairline-soft);
      gap: 8px;
    }

    .card-title {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 14px;
      font-weight: 480;
      color: var(--gh-ink);
      letter-spacing: -0.01em;
    }

    .metric-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .metric-tile {
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      border-radius: 8px;
      padding: 10px 12px;
      min-width: 0;
    }

    .metric-label {
      font-family: var(--font-mono);
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--gh-ink-muted);
      margin-bottom: 4px;
    }

    .metric-val {
      font-family: var(--font-mono);
      font-size: 13.5px;
      font-weight: 550;
      color: var(--gh-ink);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .check-list {
      border: 1px solid var(--gh-hairline);
      border-radius: 8px;
      background: var(--gh-surface-soft);
      overflow: hidden;
    }

    .check-row {
      min-height: 34px;
      padding: 5px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-bottom: 1px solid var(--gh-hairline-soft);
    }

    .check-row:last-child {
      border-bottom: none;
    }

    .check-row:hover {
      background: var(--gh-control-fill);
    }

    .scan-banner {
      border-radius: 8px;
      padding: 10px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border: 1px solid var(--gh-green-border);
      background: var(--gh-green-soft);
    }

    .scan-banner.flagged {
      border-color: var(--gh-err-border);
      background: var(--gh-err-bg);
    }

    /* Split Console (Hairline Grid Cells) */
    .console-grid {
      flex: 1;
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
      min-height: 480px;
    }

    .console-panel {
      background: var(--gh-canvas);
      border-radius: 0px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      min-width: 0;
      border-right: 1px solid var(--gh-hairline);
    }

    .console-panel:last-child {
      border-right: none;
    }

    .console-bar {
      min-height: 44px;
      padding: 8px 16px;
      background: var(--gh-surface-soft);
      border-bottom: 1px solid var(--gh-hairline);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .console-heading {
      font-weight: 480;
      font-size: 14px;
      color: var(--gh-ink);
    }

    .inspector-subbar {
      padding: 8px 16px;
      background: var(--gh-canvas);
      border-bottom: 1px solid var(--gh-hairline);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .seg-group {
      display: inline-flex;
      flex-wrap: wrap;
      background: var(--gh-control-fill);
      border: 1px solid var(--gh-hairline);
      border-radius: 6px;
      padding: 2px;
      gap: 2px;
    }

    .seg-btn {
      padding: 4px 9px;
      border-radius: 4px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--gh-ink-muted);
      white-space: nowrap;
      transition: background-color 0.12s ease, color 0.12s ease;
    }

    .seg-btn:hover {
      color: var(--gh-ink);
    }

    .seg-btn.active {
      background: var(--gh-canvas);
      color: var(--gh-green-rule);
      font-weight: 550;
      border: 1px solid var(--gh-hairline-strong);
    }

    .terminal-box {
      flex: 1;
      max-height: 580px;
      background: var(--gh-canvas);
      padding: 16px;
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
      color: var(--gh-ink-body);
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
      background: var(--gh-canvas);
      min-height: 360px;
    }

    .mcp-pane {
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
      max-height: 580px;
      overflow: auto;
    }

    .mcp-pane + .mcp-pane {
      border-left: 1px solid var(--gh-hairline);
    }

    .pane-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 550;
      color: var(--gh-ink-muted);
      letter-spacing: 0.04em;
    }

    .tool-meta {
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      border-top: 2px solid var(--gh-green-rule);
      border-radius: 8px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .tool-meta-name {
      font-family: var(--font-mono);
      font-size: 12.5px;
      font-weight: 600;
      color: var(--gh-ink);
    }

    .tool-meta-desc {
      font-size: 12px;
      color: var(--gh-ink-muted);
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
      color: var(--gh-ink);
    }

    .required-mark {
      color: var(--gh-err-ink);
      margin-left: 3px;
      font-weight: 700;
    }

    .form-type-tag {
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--gh-ink-muted);
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      border-radius: 9999px;
      padding: 1px 7px;
    }

    .form-input {
      width: 100%;
      height: 34px;
      padding: 0 10px;
      border-radius: 6px;
      background: var(--gh-canvas);
      border: 1px solid var(--gh-hairline-strong);
      color: var(--gh-ink);
      font-family: var(--font-mono);
      font-size: 12px;
      transition: border-color 0.12s ease;
    }

    .form-input:focus {
      border-color: var(--gh-green-rule);
    }

    .form-desc {
      font-size: 11.5px;
      color: var(--gh-ink-muted);
      line-height: 1.4;
    }

    .form-check-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      cursor: pointer;
    }

    .form-check-row:hover {
      border-color: var(--gh-hairline-strong);
    }

    .form-check-row input[type="checkbox"] {
      margin-top: 2px;
      accent-color: var(--gh-green);
      width: 14px;
      height: 14px;
      cursor: pointer;
    }

    .empty-note {
      padding: 14px;
      border-radius: 8px;
      border: 1px dashed var(--gh-hairline-strong);
      color: var(--gh-ink-muted);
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
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      border-radius: 8px;
      padding: 12px;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.5;
      color: var(--gh-ink-body);
    }

    .mcp-editor:focus {
      border-color: var(--gh-green-rule);
    }

    .mcp-select {
      height: 30px;
      padding: 0 10px;
      border-radius: 6px;
      background: var(--gh-canvas);
      border: 1px solid var(--gh-hairline-strong);
      color: var(--gh-ink);
      font-family: var(--font-mono);
      font-size: 12px;
      max-width: 220px;
    }

    /* ToolCallErrorPanel-inspired explicit error banner */
    .error-panel {
      border-radius: 8px;
      border: 1px solid var(--gh-err-border);
      background: var(--gh-err-bg);
      padding: 10px 12px;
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
      font-weight: 550;
      font-size: 12.5px;
      color: var(--gh-err-ink);
    }

    .error-panel-body {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--gh-ink-body);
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
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--gh-surface-soft);
      border: 1px solid var(--gh-hairline);
      display: flex;
      flex-direction: column;
      gap: 4px;
      transition: border-color 0.12s ease, background-color 0.12s ease;
    }

    .resource-item:hover, .resource-item.active {
      border-color: var(--gh-green-rule);
      background: var(--gh-canvas);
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
      color: var(--gh-green-rule);
    }

    @media (max-width: 1120px) {
      .bento-grid, .console-grid, .mcp-split {
        grid-template-columns: 1fr;
      }
      .card {
        border-right: none;
        border-bottom: 1px solid var(--gh-hairline);
      }
      .card:last-child {
        border-bottom: none;
      }
      .console-panel {
        border-right: none;
        border-bottom: 1px solid var(--gh-hairline);
      }
      .console-panel:last-child {
        border-bottom: none;
      }
      .mcp-pane + .mcp-pane {
        border-left: none;
        border-top: 1px solid var(--gh-hairline);
      }
    }
  </style>
</head>
<body data-mission-control-mode="${mode}">
  <header class="topbar">
    <div class="brand">
      <span class="monogram" aria-hidden="true">S&gt;_</span>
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
      <svg class="workspace-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
      </svg>
      <input id="workspace-path" class="workspace-input" type="text" aria-label="Workspace path" value="${safeWorkspace}" />
    </div>

    <div class="topbar-actions">
      <a href="https://github.com/superhypersource/super-cli" target="_blank" rel="noreferrer" class="gh-link">GitHub ↗</a>
      <span id="backend-pill" class="pill pill-cyan">${isDemo ? "pages-demo" : "phase1-ts"}</span>
      <button id="theme-toggle-btn" type="button" class="theme-toggle" aria-label="Toggle light or dark theme">
        <span id="theme-toggle-label">Dark mode</span>
      </button>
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
          <span class="card-title"><span class="eyebrow-cursor" aria-hidden="true">_</span>Runtime Status</span>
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
          <span class="card-title"><span class="eyebrow-cursor" aria-hidden="true">_</span>Manifesto Doctor</span>
          <span id="doctor-badge" class="pill pill-emerald">Checking…</span>
        </div>
        <div id="doctor-list" class="check-list"></div>
      </article>

      <article class="card">
        <div class="card-head">
          <span class="card-title"><span class="eyebrow-cursor" aria-hidden="true">_</span>Secret Scanner</span>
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
            <div id="scan-status-title" style="font-weight: 550; font-size: 13px; color: var(--gh-ink);">Ready</div>
            <div id="scan-status-sub" style="font-size: 11px; color: var(--text-secondary);">Run scan to inspect directory</div>
          </div>
          <span id="scan-pill" class="pill pill-emerald">CLEAN</span>
        </div>
      </article>
    </section>

    <section class="console-grid">
      <div class="console-panel">
        <div class="console-bar">
          <span class="console-heading"><span class="eyebrow-cursor" aria-hidden="true">_</span>CLI Command Runner</span>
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
          <span class="console-heading"><span class="eyebrow-cursor" aria-hidden="true">_</span>MCP JSON-RPC 2.0 Inspector</span>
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
            <button id="send-mcp-btn" type="button" class="btn-primary" style="height: 30px;">Execute tools/call</button>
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

    async function postMcp(payload) {
      if (IS_DEMO_MODE) {
        const json = await simulateDemoMcp(payload);
        return { ok: true, httpStatus: 200, json };
      }

      let res;
      try {
        res = await fetch('/api/mcp', {
          method: 'POST',
          headers: buildApiHeaders(),
          body: JSON.stringify(payload)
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

      const rawText = await res.text();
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
      hideErrorPanel('mcp');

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

      const outcome = await postMcp(payload);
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

    function syncThemeToggleLabel() {
      const theme = document.documentElement.getAttribute('data-theme') || 'light';
      const label = document.getElementById('theme-toggle-label');
      if (label) {
        label.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
      }
    }

    document.getElementById('theme-toggle-btn').addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem('super-cli-theme', next);
      } catch {
        // ignore storage errors
      }
      syncThemeToggleLabel();
    });
    syncThemeToggleLabel();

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
