import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS } from "../core/tools.ts";

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Renders the Stitch-designed Obsidian Precision Mission Control & MCP Inspector HTML.
 */
export function renderMissionControlHtml(defaultWorkspace: string): string {
  const safeWorkspace = escapeHtml(defaultWorkspace);
  const safeTitle = escapeHtml(`${CLI_NAME} v${CLI_VERSION}`);
  const toolCount = CORE_TOOLS.length;
  const defaultCmd = CORE_TOOLS[0]?.cliCommand ?? "status";
  const cliButtonsHtml = CORE_TOOLS.map(
    (tool, index) =>
      `<button type="button" class="seg-btn${index === 0 ? " active" : ""}" data-cmd="${escapeHtml(tool.cliCommand)}">${escapeHtml(tool.cliCommand)}</button>`,
  ).join("\n              ");
  const mcpOptionsHtml = CORE_TOOLS.map(
    (tool) => `<option value="${escapeHtml(tool.name)}">${escapeHtml(tool.name)}</option>`,
  ).join("\n              ");
  const cliToMcpMapJson = JSON.stringify(
    Object.fromEntries(CORE_TOOLS.map((tool) => [tool.cliCommand, tool.name])),
  ).replaceAll("<", "\\u003c");
  const defaultCmdJson = JSON.stringify(defaultCmd).replaceAll("<", "\\u003c");

  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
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
    :root {
      --bg-void: #06080c;
      --bg-card: #0c1017;
      --bg-elevated: #131a24;
      --border: #1e293b;
      --emerald: #10b981;
      --emerald-soft: rgba(16, 185, 129, 0.12);
      --cyan: #22d3ee;
      --cyan-soft: rgba(34, 211, 238, 0.12);
      --amber: #f59e0b;
      --amber-soft: rgba(245, 158, 11, 0.12);
      --rose: #fb7185;
      --rose-soft: rgba(251, 113, 133, 0.12);
      --text: #f8fafc;
      --text-secondary: #94a3b8;
      --text-muted: #64748b;
      --font-sans: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      --font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }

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

    .pill-rose {
      background: var(--rose-soft);
      border-color: rgba(251, 113, 133, 0.35);
      color: var(--rose);
    }

    .pill-amber {
      background: var(--amber-soft);
      border-color: rgba(245, 158, 11, 0.35);
      color: var(--amber);
    }

    .dot-pulse {
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      background: var(--emerald);
      box-shadow: 0 0 8px rgba(16, 185, 129, 0.8);
    }

    .pill-rose .dot-pulse {
      background: var(--rose);
      box-shadow: 0 0 8px rgba(251, 113, 133, 0.8);
    }

    .pill-amber .dot-pulse {
      background: var(--amber);
      box-shadow: 0 0 8px rgba(245, 158, 11, 0.8);
    }

    .pill-cyan .dot-pulse {
      background: var(--cyan);
      box-shadow: 0 0 8px rgba(34, 211, 238, 0.8);
    }

    .outage-banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      padding: 10px 14px;
      border-radius: 8px;
      background: var(--rose-soft);
      border: 1px solid rgba(251, 113, 133, 0.4);
      color: var(--text);
      margin-bottom: 12px;
    }

    .outage-banner.visible {
      display: flex;
    }

    .btn-secondary.active {
      background: var(--amber-soft);
      border-color: rgba(245, 158, 11, 0.45);
      color: var(--amber);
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
    }

    .btn-primary:hover {
      filter: brightness(1.08);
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
    }

    .btn-secondary:hover, .btn-secondary.active {
      border-color: var(--cyan);
      color: var(--text);
    }

    /* Main Grid */
    .main {
      max-width: 1520px;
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
    }

    .check-list {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg-void);
      overflow: hidden;
    }

    .check-row {
      height: 32px;
      padding: 0 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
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
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      min-height: 430px;
    }

    .console-panel {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 8px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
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

    .seg-group {
      display: inline-flex;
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
    }

    .seg-btn.active {
      background: var(--bg-elevated);
      color: var(--emerald);
    }

    .terminal-box {
      flex: 1;
      background: var(--bg-void);
      padding: 12px;
      overflow: auto;
      position: relative;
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

    .mcp-split {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      background: var(--bg-void);
      min-height: 0;
    }

    .mcp-pane {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }

    .mcp-pane + .mcp-pane {
      border-left: 1px solid var(--border);
    }

    .mcp-editor {
      flex: 1;
      min-height: 280px;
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
    }

    @media (max-width: 1024px) {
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
<body>
  <header class="topbar">
    <div class="brand">
      <span class="monogram">S&gt;_</span>
      <span class="brand-title">Super CLI</span>
      <span class="pill">v${CLI_VERSION}</span>
      <span id="connection-pill" class="pill pill-cyan">
        <span class="dot-pulse"></span>
        <span id="connection-label">Backend: connecting…</span>
      </span>
    </div>

    <div class="workspace-wrap">
      <svg class="workspace-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
      </svg>
      <input id="workspace-path" class="workspace-input" type="text" aria-label="Workspace path" value="${safeWorkspace}" />
    </div>

    <div class="topbar-actions">
      <a href="https://github.com/superhypersource/super-cli" target="_blank" rel="noreferrer" class="pill" style="text-decoration:none;">GitHub</a>
      <span id="backend-pill" class="pill pill-cyan">connecting…</span>
      <button id="demo-mode-toggle" type="button" class="btn-secondary mono" title="Explicitly toggle offline Demo Mode">Demo Mode: OFF</button>
      <button id="run-all-btn" type="button" class="btn-primary">
        <span>▶</span>
        <span>Run All Checks</span>
      </button>
    </div>
  </header>

  <main class="main">
    <div id="outage-banner" class="outage-banner" role="alert">
      <div>
        <strong style="color: var(--rose);">Backend disconnected.</strong>
        <span id="outage-detail" style="margin-left: 6px; color: var(--text-secondary);">Unable to reach local Mission Control API.</span>
      </div>
      <div style="display: flex; align-items: center; gap: 8px;">
        <button id="retry-backend-btn" type="button" class="btn-secondary">Retry</button>
        <button id="enable-demo-btn" type="button" class="btn-secondary">Enable Demo Mode</button>
      </div>
    </div>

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
            <div class="metric-val" style="color: var(--emerald)">${toolCount}/${toolCount} SYNCED</div>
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
          <span id="scan-pill" class="pill pill-cyan">PENDING</span>
        </div>
      </article>
    </section>

    <section class="console-grid">
      <div class="console-panel">
        <div class="console-bar">
          <span style="font-weight: 600;">CLI Command Runner</span>
          <div style="display: flex; align-items: center; gap: 8px;">
            <div class="seg-group">
              ${cliButtonsHtml}
            </div>
            <button id="json-toggle" type="button" class="btn-secondary mono">--json</button>
          </div>
        </div>
        <div class="terminal-box">
          <pre id="cli-output" class="pre-out">Loading...</pre>
        </div>
      </div>

      <div class="console-panel">
        <div class="console-bar">
          <span style="font-weight: 600;">MCP JSON-RPC 2.0 Inspector</span>
          <div style="display: flex; align-items: center; gap: 8px;">
            <select id="mcp-tool-select" class="mcp-select" aria-label="Select MCP tool">
              ${mcpOptionsHtml}
            </select>
            <button id="send-mcp-btn" type="button" class="btn-primary" style="height: 28px;">Send tools/call</button>
          </div>
        </div>
        <div class="mcp-split">
          <div class="mcp-pane">
            <div style="display: flex; justify-content: space-between; font-size: 11px; color: var(--text-secondary);">
              <span>REQUEST PAYLOAD</span>
              <span class="mono" style="color: var(--cyan);">jsonrpc: "2.0"</span>
            </div>
            <textarea id="mcp-req" class="mcp-editor" spellcheck="false"></textarea>
          </div>
          <div class="mcp-pane">
            <div style="display: flex; justify-content: space-between; font-size: 11px; color: var(--text-secondary);">
              <span>RESPONSE</span>
              <span id="mcp-latency" class="mono" style="color: var(--emerald);">—</span>
            </div>
            <pre id="mcp-res" class="pre-out mcp-editor" style="overflow: auto;"></pre>
          </div>
        </div>
      </div>
    </section>
  </main>

  <script>
    const CLI_TO_MCP = ${cliToMcpMapJson};
    let activeCmd = ${defaultCmdJson};
    let jsonMode = false;
    let demoMode = false;

    const workspaceEl = document.getElementById('workspace-path');
    const cliOutputEl = document.getElementById('cli-output');
    const mcpSelectEl = document.getElementById('mcp-tool-select');
    const mcpReqEl = document.getElementById('mcp-req');
    const mcpResEl = document.getElementById('mcp-res');
    const connectionPillEl = document.getElementById('connection-pill');
    const connectionLabelEl = document.getElementById('connection-label');
    const outageBannerEl = document.getElementById('outage-banner');
    const outageDetailEl = document.getElementById('outage-detail');
    const demoToggleEl = document.getElementById('demo-mode-toggle');

    function setConnectionState(state, detail) {
      if (demoMode) {
        connectionPillEl.className = 'pill pill-amber';
        connectionLabelEl.textContent = 'Demo Mode (offline)';
        outageBannerEl.classList.remove('visible');
        return;
      }
      if (state === 'connected') {
        connectionPillEl.className = 'pill pill-emerald';
        connectionLabelEl.textContent = 'Backend: live';
        outageBannerEl.classList.remove('visible');
      } else if (state === 'connecting') {
        connectionPillEl.className = 'pill pill-cyan';
        connectionLabelEl.textContent = 'Backend: connecting…';
      } else {
        connectionPillEl.className = 'pill pill-rose';
        connectionLabelEl.textContent = 'Backend: offline';
        outageDetailEl.textContent = detail || 'Unable to reach local Mission Control API.';
        outageBannerEl.classList.add('visible');
      }
    }

    function updateDemoToggleUi() {
      demoToggleEl.textContent = demoMode ? 'Demo Mode: ON' : 'Demo Mode: OFF';
      demoToggleEl.classList.toggle('active', demoMode);
    }

    function getWorkspace() {
      return workspaceEl.value.trim();
    }

    function getDefaultToolArgs(toolName) {
      const path = getWorkspace();
      if (toolName === 'super_status') {
        return {};
      }
      if (toolName === 'super_mesh') {
        return path ? { path, strict: false } : { strict: false };
      }
      if (toolName === 'super_verify') {
        return path ? { path } : {};
      }
      if (toolName === 'super_forge') {
        return path
          ? { sector: 'retail', path, execute: false }
          : { sector: 'retail', execute: false };
      }
      return path ? { path } : {};
    }

    function localFallbackRun(tool, args) {
      const ws = (args && args.path) || getWorkspace() || 'superhypersource/super-cli';
      if (tool === 'super_status') {
        return {
          ok: true,
          summary: 'super-cli v${CLI_VERSION} (pages-demo) in browser',
          data: {
            name: '${CLI_NAME}',
            version: '${CLI_VERSION}',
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
        const nodes = [
          { name: 'super-cli', path: ws, mcpReady: true, manifestoReady: true },
          { name: 'hypergit', path: ws + '/../hypergit', mcpReady: true, manifestoReady: true },
          { name: 'repostitch', path: ws + '/../repostitch', mcpReady: true, manifestoReady: true },
          { name: 'devstack-box', path: ws + '/../devstack-box', mcpReady: true, manifestoReady: true }
        ];
        return {
          ok: true,
          summary: 'Neural Mesh [multi-node]: 4 nodes discovered in ' + ws + ' (4 MCP/bridge-ready, 4 Manifesto-ready)',
          data: {
            orgRoot: ws,
            mode: 'multi-node',
            strict: Boolean(args && args.strict),
            nodeCount: nodes.length,
            mcpReadyCount: nodes.length,
            manifestoReadyCount: nodes.length,
            nodes,
            nextActions: []
          }
        };
      }
      if (tool === 'super_verify') {
        const doctor = localFallbackRun('super_doctor', { path: ws });
        const secretScan = localFallbackRun('super_secret_scan', { path: ws });
        const mesh = localFallbackRun('super_mesh', { path: ws });
        return {
          ok: true,
          summary: 'Verify PASSED: ' + doctor.summary + ' | ' + secretScan.summary + ' | ' + mesh.summary,
          data: {
            targetDir: ws,
            doctor: doctor.data,
            secretScan: secretScan.data,
            mesh: mesh.data
          }
        };
      }
      if (tool === 'super_forge') {
        const sector = (args && args.sector) || 'retail';
        const verify = localFallbackRun('super_verify', { path: ws });
        return {
          ok: true,
          summary: 'Forge [dry-run] (' + sector + ') -> ' + verify.summary,
          data: {
            mode: 'dry-run',
            sector: { id: sector },
            orgRoot: ws,
            stages: {
              discover: { executed: false },
              assemble: { executed: false },
              containerize: { executed: false }
            },
            verification: verify.data
          }
        };
      }
      return {
        ok: true,
        summary: tool + ' completed in pages-demo mode',
        data: { tool, targetDir: ws, backend: 'pages-demo', arguments: args || {} }
      };
    }

    async function runTool(tool, args) {
      if (demoMode) {
        return localFallbackRun(tool, args);
      }
      try {
        const res = await fetch('/api/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool, arguments: args })
        });
        if (!res.ok) {
          let detail = 'HTTP ' + res.status;
          try {
            const errBody = await res.json();
            if (errBody && errBody.error) detail = errBody.error;
          } catch {}
          throw new Error(detail);
        }
        const payload = await res.json();
        setConnectionState('connected');
        return payload;
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        setConnectionState('offline', message);
        return {
          ok: false,
          disconnected: true,
          error: message,
          summary: 'Backend error (' + tool + '): ' + message,
          data: null
        };
      }
    }

    async function refreshOverview() {
      const path = getWorkspace();
      const [statusRes, doctorRes, scanRes] = await Promise.all([
        runTool('super_status', {}),
        runTool('super_doctor', path ? { path } : {}),
        runTool('super_secret_scan', path ? { path } : {})
      ]);

      const backendPill = document.getElementById('backend-pill');
      const statBackend = document.getElementById('stat-backend');
      if (statusRes.ok && statusRes.data) {
        document.getElementById('stat-node').textContent = statusRes.data.nodeVersion;
        document.getElementById('stat-platform').textContent = statusRes.data.platform + '-' + statusRes.data.arch;
        statBackend.textContent = statusRes.data.backend;
        statBackend.style.color = demoMode ? 'var(--amber)' : 'var(--emerald)';
        backendPill.textContent = statusRes.data.backend;
        backendPill.className = 'pill ' + (demoMode ? 'pill-amber' : 'pill-cyan');
      } else {
        document.getElementById('stat-node').textContent = '—';
        document.getElementById('stat-platform').textContent = '—';
        statBackend.textContent = 'offline';
        statBackend.style.color = 'var(--rose)';
        backendPill.textContent = 'offline';
        backendPill.className = 'pill pill-rose';
      }

      const doctorBadge = document.getElementById('doctor-badge');
      const doctorList = document.getElementById('doctor-list');
      if (doctorRes.data && Array.isArray(doctorRes.data.checks)) {
        const checks = doctorRes.data.checks;
        const passed = checks.filter((c) => c.ok).length;
        doctorBadge.textContent = passed + '/' + checks.length + ' checks passed';
        doctorBadge.className = 'pill ' + (doctorRes.ok ? (demoMode ? 'pill-amber' : 'pill-emerald') : 'pill-rose');

        doctorList.innerHTML = checks.map((c) => (
          '<div class="check-row">' +
            '<span class="mono" style="color:' + (c.ok ? 'var(--emerald)' : 'var(--rose)') + '">' + (c.ok ? '✓ ' : '✕ ') + c.name + '</span>' +
            '<span class="mono" style="color:var(--text-secondary)">' + c.detail + '</span>' +
          '</div>'
        )).join('');
      } else {
        doctorBadge.textContent = 'ERROR';
        doctorBadge.className = 'pill pill-rose';
        doctorList.innerHTML =
          '<div class="check-row">' +
            '<span class="mono" style="color:var(--rose)">✕ Backend unreachable</span>' +
            '<span class="mono" style="color:var(--text-secondary)">' + (doctorRes.error || 'Request failed') + '</span>' +
          '</div>';
      }

      const scanBanner = document.getElementById('scan-banner');
      const scanPill = document.getElementById('scan-pill');
      if (scanRes.data && !scanRes.disconnected) {
        const findings = scanRes.data.findings || [];
        document.getElementById('scan-files').textContent = scanRes.data.filesScanned + ' files';
        document.getElementById('scan-findings-count').textContent = String(findings.length);
        if (scanRes.ok) {
          scanBanner.className = 'scan-banner';
          document.getElementById('scan-status-title').textContent = demoMode ? '0 findings (demo)' : '0 findings';
          document.getElementById('scan-status-sub').textContent = demoMode
            ? 'Synthetic Demo Mode result (not a live scan)'
            : 'No leaked tokens or .env secrets detected';
          scanPill.className = 'pill ' + (demoMode ? 'pill-amber' : 'pill-emerald');
          scanPill.textContent = demoMode ? 'DEMO' : 'CLEAN';
        } else {
          scanBanner.className = 'scan-banner flagged';
          document.getElementById('scan-status-title').textContent = findings.length + ' finding(s) flagged';
          document.getElementById('scan-status-sub').textContent = findings[0]
            ? findings[0].file + ':' + findings[0].line + ' (' + findings[0].rule + ')'
            : (scanRes.summary || 'Secret scan failed');
          scanPill.className = 'pill pill-rose';
          scanPill.textContent = 'ALERT';
        }
      } else {
        document.getElementById('scan-files').textContent = '—';
        document.getElementById('scan-findings-count').textContent = '—';
        scanBanner.className = 'scan-banner flagged';
        document.getElementById('scan-status-title').textContent = 'Scan unavailable';
        document.getElementById('scan-status-sub').textContent = scanRes.error || 'Backend unreachable';
        scanPill.className = 'pill pill-rose';
        scanPill.textContent = 'ERROR';
      }
    }

    async function runCliTab() {
      const toolName = CLI_TO_MCP[activeCmd];
      if (!toolName) {
        cliOutputEl.textContent = 'Unknown CLI command: ' + activeCmd;
        return;
      }
      const args = getDefaultToolArgs(toolName);
      const result = await runTool(toolName, args);
      const header = '$ super ' + activeCmd + (jsonMode ? ' --json' : '') + (demoMode ? ' [DEMO MODE]' : '') + '\\n\\n';
      if (result.disconnected) {
        cliOutputEl.textContent = header + JSON.stringify({
          ok: false,
          error: result.error,
          hint: 'Start "super ui" backend or toggle Demo Mode explicitly.'
        }, null, 2);
        return;
      }
      cliOutputEl.textContent = header + (jsonMode ? JSON.stringify(result, null, 2) : result.summary + '\\n\\n' + JSON.stringify(result.data, null, 2));
    }

    function updateMcpEditor() {
      const tool = mcpSelectEl.value;
      const payload = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: tool,
          arguments: getDefaultToolArgs(tool)
        }
      };
      mcpReqEl.value = JSON.stringify(payload, null, 2);
    }

    async function sendMcp() {
      const started = performance.now();
      const latencyEl = document.getElementById('mcp-latency');
      let parsed;
      try {
        parsed = JSON.parse(mcpReqEl.value);
      } catch (err) {
        latencyEl.textContent = 'ERROR';
        latencyEl.style.color = 'var(--rose)';
        mcpResEl.textContent = 'Invalid JSON payload: ' + err.message;
        return;
      }
      if (demoMode) {
        const toolName = (parsed && parsed.params && parsed.params.name) || 'super_status';
        const toolArgs = (parsed && parsed.params && parsed.params.arguments) || {};
        const fallback = localFallbackRun(toolName, toolArgs);
        const json = {
          jsonrpc: '2.0',
          id: parsed && parsed.id !== undefined ? parsed.id : 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify(fallback, null, 2) }],
            isError: !fallback.ok,
            demoMode: true
          }
        };
        latencyEl.textContent = 'DEMO';
        latencyEl.style.color = 'var(--amber)';
        mcpResEl.textContent = JSON.stringify(json, null, 2);
        return;
      }
      let json;
      try {
        const res = await fetch('/api/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed)
        });
        const text = await res.text();
        let body = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {}
        if (!res.ok) {
          const errMessage = (body && body.error && body.error.message) || ('HTTP ' + res.status);
          throw new Error(errMessage);
        }
        json = body;
        setConnectionState('connected');
        const elapsed = (performance.now() - started).toFixed(1) + 'ms';
        latencyEl.textContent = elapsed;
        latencyEl.style.color = json && json.error ? 'var(--rose)' : 'var(--emerald)';
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        setConnectionState('offline', message);
        json = {
          jsonrpc: '2.0',
          id: parsed && parsed.id !== undefined ? parsed.id : null,
          error: {
            code: -32000,
            message: 'Backend request failed: ' + message
          }
        };
        latencyEl.textContent = 'ERROR';
        latencyEl.style.color = 'var(--rose)';
      }
      mcpResEl.textContent = JSON.stringify(json, null, 2);
    }

    document.querySelectorAll('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCmd = btn.getAttribute('data-cmd');
        document.querySelectorAll('[data-cmd]').forEach((b) => b.classList.toggle('active', b === btn));
        void runCliTab();
      });
    });

    document.getElementById('json-toggle').addEventListener('click', (e) => {
      jsonMode = !jsonMode;
      e.currentTarget.classList.toggle('active', jsonMode);
      void runCliTab();
    });

    mcpSelectEl.addEventListener('change', () => {
      updateMcpEditor();
      void sendMcp();
    });

    document.getElementById('send-mcp-btn').addEventListener('click', () => {
      void sendMcp();
    });

    async function runAllPanels() {
      await refreshOverview();
      await runCliTab();
      await sendMcp();
    }

    document.getElementById('run-all-btn').addEventListener('click', () => {
      void runAllPanels();
    });

    document.getElementById('retry-backend-btn').addEventListener('click', () => {
      demoMode = false;
      updateDemoToggleUi();
      setConnectionState('connecting');
      void runAllPanels();
    });

    document.getElementById('enable-demo-btn').addEventListener('click', () => {
      demoMode = true;
      updateDemoToggleUi();
      setConnectionState('demo');
      void runAllPanels();
    });

    demoToggleEl.addEventListener('click', () => {
      demoMode = !demoMode;
      updateDemoToggleUi();
      setConnectionState(demoMode ? 'demo' : 'connecting');
      void runAllPanels();
    });

    updateDemoToggleUi();
    updateMcpEditor();
    void refreshOverview();
    void runCliTab();
    void sendMcp();
  </script>
</body>
</html>`;
}
