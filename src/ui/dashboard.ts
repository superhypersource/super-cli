import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";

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

    .dot-pulse {
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      background: var(--emerald);
      box-shadow: 0 0 8px rgba(16, 185, 129, 0.8);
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
      padding: 0 110px 0 30px;
      border-radius: 6px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 12px;
      outline: none;
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }

    .workspace-input:focus {
      border-color: var(--emerald);
    }

    .workspace-input.is-error {
      border-color: rgba(251, 113, 133, 0.65);
      box-shadow: 0 0 0 1px rgba(251, 113, 133, 0.22);
    }

    .workspace-input.is-error:focus {
      border-color: var(--rose);
      box-shadow: 0 0 0 2px rgba(251, 113, 133, 0.28);
    }

    .workspace-icon {
      position: absolute;
      left: 9px;
      color: var(--text-muted);
      pointer-events: none;
      transition: color 0.15s ease;
    }

    .workspace-icon.is-error {
      color: var(--rose);
    }

    .workspace-hint {
      position: absolute;
      right: 10px;
      font-size: 10.5px;
      color: var(--text-muted);
      pointer-events: none;
      user-select: none;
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

    .btn-primary:hover:not(:disabled) {
      filter: brightness(1.08);
    }

    .btn-primary:disabled {
      opacity: 0.65;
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

    .scan-banner.error-banner {
      border-color: rgba(251, 113, 133, 0.48);
      background: rgba(136, 19, 55, 0.24);
      flex-direction: column;
      align-items: stretch;
      gap: 7px;
    }

    .error-banner-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    .error-banner-title-group {
      display: flex;
      align-items: center;
      gap: 7px;
    }

    .error-title {
      font-weight: 600;
      font-size: 12.5px;
      color: #fda4af;
    }

    .error-detail {
      font-size: 11px;
      color: rgba(254, 205, 211, 0.8);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .error-panel {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 10px;
      padding: 12px;
      border-radius: 6px;
      border: 1px solid rgba(251, 113, 133, 0.45);
      background: rgba(136, 19, 55, 0.22);
    }

    .error-panel-body {
      display: flex;
      align-items: flex-start;
      gap: 9px;
    }

    .error-panel-icon {
      color: var(--rose);
      flex-shrink: 0;
      margin-top: 1px;
    }

    .error-panel-msg {
      margin: 4px 0 0;
      font-size: 11.5px;
      color: rgba(254, 205, 211, 0.78);
      line-height: 1.45;
      word-break: break-word;
    }

    .error-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
    }

    .btn-inline {
      height: 24px;
      padding: 0 8px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      transition: background-color 0.15s ease, border-color 0.15s ease;
    }

    .btn-inline-retry {
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      color: var(--text);
    }

    .btn-inline-retry:hover {
      border-color: var(--text-secondary);
    }

    .btn-inline-reset {
      background: rgba(251, 113, 133, 0.15);
      border: 1px solid rgba(251, 113, 133, 0.42);
      color: #fda4af;
    }

    .btn-inline-reset:hover {
      background: rgba(251, 113, 133, 0.25);
    }

    .cli-cmd-line {
      color: var(--text);
    }

    .cli-prompt {
      color: var(--emerald);
    }

    .cli-error-line {
      color: var(--rose);
      margin-top: 10px;
      display: block;
    }

    .cli-exit-line {
      color: var(--text-muted);
      margin-top: 4px;
      display: block;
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
      height: 40px;
      padding: 0 12px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border);
      display: flex;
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
      <span class="pill pill-emerald">
        <span class="dot-pulse"></span>
        MCP stdio: ready
      </span>
    </div>

    <div class="workspace-wrap">
      <svg id="workspace-icon" class="workspace-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
      </svg>
      <input id="workspace-path" class="workspace-input" type="text" aria-label="Workspace path" value="${safeWorkspace}" />
      <span class="workspace-hint">Press Enter to run</span>
    </div>

    <div class="topbar-actions">
      <a href="https://github.com/superhypersource/super-cli" target="_blank" rel="noreferrer" class="pill" style="text-decoration:none;">GitHub</a>
      <span id="backend-pill" class="pill pill-cyan">phase1-ts</span>
      <button id="run-all-btn" type="button" class="btn-primary">
        <span id="run-all-icon">▶</span>
        <span id="run-all-label">Run All Checks</span>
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
            <div class="metric-val" style="color: var(--emerald)">3/3 SYNCED</div>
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
          <div style="display: flex; align-items: center; gap: 8px;">
            <div class="seg-group">
              <button type="button" class="seg-btn active" data-cmd="status">status</button>
              <button type="button" class="seg-btn" data-cmd="doctor">doctor</button>
              <button type="button" class="seg-btn" data-cmd="scan">scan</button>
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
              <option value="super_status">super_status</option>
              <option value="super_doctor">super_doctor</option>
              <option value="super_secret_scan">super_secret_scan</option>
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
    let activeCmd = 'status';
    let jsonMode = false;
    let isRunningAll = false;

    const isDemoMode = new URLSearchParams(window.location.search).get('demo') === '1';
    const workspaceEl = document.getElementById('workspace-path');
    const workspaceIconEl = document.getElementById('workspace-icon');
    const defaultWorkspace = workspaceEl.value;
    const runAllBtn = document.getElementById('run-all-btn');
    const runAllIconEl = document.getElementById('run-all-icon');
    const runAllLabelEl = document.getElementById('run-all-label');
    const cliOutputEl = document.getElementById('cli-output');
    const mcpSelectEl = document.getElementById('mcp-tool-select');
    const mcpReqEl = document.getElementById('mcp-req');
    const mcpResEl = document.getElementById('mcp-res');
    const mcpLatencyEl = document.getElementById('mcp-latency');

    function escapeClientHtml(input) {
      return String(input)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    }

    function getWorkspace() {
      return workspaceEl.value.trim();
    }

    function setWorkspaceErrorState(hasError) {
      workspaceEl.classList.toggle('is-error', hasError);
      workspaceIconEl.classList.toggle('is-error', hasError);
      if (hasError) {
        workspaceEl.setAttribute('aria-invalid', 'true');
      } else {
        workspaceEl.removeAttribute('aria-invalid');
      }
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

    async function runTool(tool, args) {
      if (isDemoMode) {
        return localFallbackRun(tool, args);
      }
      try {
        const res = await fetch('/api/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool, arguments: args })
        });
        const payload = await res.json().catch(() => null);
        if (!res.ok) {
          const message =
            (payload && typeof payload.error === 'string' && payload.error) ||
            ('Request failed with HTTP ' + res.status);
          return { ok: false, error: message, status: res.status };
        }
        return payload;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to reach /api/run';
        return { ok: false, error: message };
      }
    }

    function wireRecoveryButtons(container) {
      container.querySelectorAll('[data-action="retry"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          void runAllChecks();
        });
      });
      container.querySelectorAll('[data-action="reset-path"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          void resetWorkspacePath();
        });
      });
    }

    async function resetWorkspacePath() {
      workspaceEl.value = defaultWorkspace;
      setWorkspaceErrorState(false);
      await runAllChecks();
    }

    function renderDoctorError(errorMessage) {
      const badge = document.getElementById('doctor-badge');
      badge.textContent = 'Path error';
      badge.className = 'pill pill-rose';

      const list = document.getElementById('doctor-list');
      list.className = '';
      const heading = errorMessage.startsWith('Directory not found')
        ? 'Directory not found'
        : 'Doctor check failed';
      list.innerHTML =
        '<div class="error-panel" role="alert">' +
          '<div class="error-panel-body">' +
            '<span class="error-panel-icon">' +
              '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
                '<circle cx="12" cy="12" r="9"></circle>' +
                '<line x1="12" y1="8" x2="12" y2="12"></line>' +
                '<line x1="12" y1="16" x2="12.01" y2="16"></line>' +
              '</svg>' +
            '</span>' +
            '<div>' +
              '<div class="error-title">' + escapeClientHtml(heading) + '</div>' +
              '<p class="error-panel-msg">' + escapeClientHtml(errorMessage) + '</p>' +
            '</div>' +
          '</div>' +
          '<div class="error-actions">' +
            '<button type="button" class="btn-inline btn-inline-retry" data-action="retry">Retry</button>' +
            '<button type="button" class="btn-inline btn-inline-reset" data-action="reset-path">Reset Path</button>' +
          '</div>' +
        '</div>';
      wireRecoveryButtons(list);
    }

    function renderScanError(errorMessage) {
      document.getElementById('scan-files').textContent = '—';
      document.getElementById('scan-findings-count').textContent = '—';
      const banner = document.getElementById('scan-banner');
      banner.className = 'scan-banner error-banner';
      banner.setAttribute('role', 'alert');
      banner.innerHTML =
        '<div class="error-banner-head">' +
          '<div class="error-banner-title-group">' +
            '<span id="scan-pill" class="pill pill-rose">ERROR</span>' +
            '<span id="scan-status-title" class="error-title">Scan failed</span>' +
          '</div>' +
          '<div class="error-actions">' +
            '<button type="button" class="btn-inline btn-inline-retry" data-action="retry">Retry</button>' +
            '<button type="button" class="btn-inline btn-inline-reset" data-action="reset-path">Reset Path</button>' +
          '</div>' +
        '</div>' +
        '<div id="scan-status-sub" class="error-detail mono" title="' + escapeClientHtml(errorMessage) + '">' +
          escapeClientHtml(errorMessage) +
        '</div>';
      wireRecoveryButtons(banner);
    }

    function renderScanSuccess(scanRes) {
      const findings = scanRes.data.findings || [];
      document.getElementById('scan-files').textContent = scanRes.data.filesScanned + ' files';
      document.getElementById('scan-findings-count').textContent = String(findings.length);
      const banner = document.getElementById('scan-banner');
      banner.removeAttribute('role');
      if (scanRes.ok) {
        banner.className = 'scan-banner';
        banner.innerHTML =
          '<div>' +
            '<div id="scan-status-title" style="font-weight: 600; font-size: 13px;">0 findings</div>' +
            '<div id="scan-status-sub" style="font-size: 11px; color: var(--text-secondary);">No leaked tokens or .env secrets detected</div>' +
          '</div>' +
          '<span id="scan-pill" class="pill pill-emerald">CLEAN</span>';
      } else {
        banner.className = 'scan-banner flagged';
        const first = findings[0];
        const detail = first ? (first.file + ':' + first.line + ' (' + first.rule + ')') : 'Secrets detected';
        banner.innerHTML =
          '<div>' +
            '<div id="scan-status-title" style="font-weight: 600; font-size: 13px;">' + findings.length + ' finding(s) flagged</div>' +
            '<div id="scan-status-sub" style="font-size: 11px; color: var(--text-secondary);">' + escapeClientHtml(detail) + '</div>' +
          '</div>' +
          '<span id="scan-pill" class="pill pill-rose">ALERT</span>';
      }
    }

    async function refreshOverview() {
      const path = getWorkspace();
      const [statusRes, doctorRes, scanRes] = await Promise.all([
        runTool('super_status', {}),
        runTool('super_doctor', path ? { path } : {}),
        runTool('super_secret_scan', path ? { path } : {})
      ]);

      if (statusRes && statusRes.data) {
        document.getElementById('stat-node').textContent = statusRes.data.nodeVersion;
        document.getElementById('stat-platform').textContent = statusRes.data.platform + '-' + statusRes.data.arch;
        document.getElementById('stat-backend').textContent = statusRes.data.backend;
        document.getElementById('backend-pill').textContent = statusRes.data.backend;
      }

      const hasPathError = Boolean((doctorRes && doctorRes.error) || (scanRes && scanRes.error));
      setWorkspaceErrorState(hasPathError);

      if (doctorRes && doctorRes.error) {
        renderDoctorError(doctorRes.error);
      } else if (doctorRes && doctorRes.data) {
        const checks = doctorRes.data.checks || [];
        const passed = checks.filter((c) => c.ok).length;
        const badge = document.getElementById('doctor-badge');
        badge.textContent = passed + '/' + checks.length + ' checks passed';
        badge.className = 'pill ' + (doctorRes.ok ? 'pill-emerald' : 'pill-rose');

        const list = document.getElementById('doctor-list');
        list.className = 'check-list';
        list.innerHTML = checks.map((c) => (
          '<div class="check-row">' +
            '<span class="mono" style="color:' + (c.ok ? 'var(--emerald)' : 'var(--rose)') + '">' + (c.ok ? '✓ ' : '✕ ') + escapeClientHtml(c.name) + '</span>' +
            '<span class="mono" style="color:var(--text-secondary)">' + escapeClientHtml(c.detail) + '</span>' +
          '</div>'
        )).join('');
      }

      if (scanRes && scanRes.error) {
        renderScanError(scanRes.error);
      } else if (scanRes && scanRes.data) {
        renderScanSuccess(scanRes);
      }
    }

    async function runCliTab() {
      const toolMap = { status: 'super_status', doctor: 'super_doctor', scan: 'super_secret_scan' };
      const path = getWorkspace();
      const args = activeCmd === 'status' ? {} : (path ? { path } : {});
      const result = await runTool(toolMap[activeCmd], args);
      const pathArg = activeCmd !== 'status' && path ? (' --path ' + path) : '';
      const cmdLine = 'super ' + activeCmd + pathArg + (jsonMode ? ' --json' : '');

      if (result && result.error) {
        if (jsonMode) {
          cliOutputEl.textContent = '$ ' + cmdLine + '\\n\\n' + JSON.stringify({ ok: false, error: result.error }, null, 2);
        } else {
          cliOutputEl.innerHTML =
            '<span class="cli-cmd-line"><span class="cli-prompt">$</span> ' + escapeClientHtml(cmdLine) + '</span>' +
            '<span class="cli-error-line">Error: ' + escapeClientHtml(result.error) + '</span>' +
            '<span class="cli-exit-line">Exit code: 1</span>';
        }
        return;
      }

      const header = '$ ' + cmdLine + '\\n\\n';
      cliOutputEl.textContent = header + (jsonMode
        ? JSON.stringify(result, null, 2)
        : result.summary + '\\n\\n' + JSON.stringify(result.data, null, 2));
    }

    function updateMcpEditor() {
      const tool = mcpSelectEl.value;
      const path = getWorkspace();
      const payload = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: tool,
          arguments: tool === 'super_status' ? {} : (path ? { path } : {})
        }
      };
      mcpReqEl.value = JSON.stringify(payload, null, 2);
    }

    async function sendMcp() {
      const started = performance.now();
      let parsed;
      try {
        parsed = JSON.parse(mcpReqEl.value);
      } catch (err) {
        mcpLatencyEl.className = 'pill pill-rose';
        mcpLatencyEl.textContent = 'INVALID JSON';
        mcpResEl.textContent = 'Invalid JSON payload: ' + err.message;
        return;
      }

      let json;
      if (isDemoMode) {
        const toolName = (parsed && parsed.params && parsed.params.name) || 'super_status';
        const toolArgs = (parsed && parsed.params && parsed.params.arguments) || {};
        const fallback = localFallbackRun(toolName, toolArgs);
        json = {
          jsonrpc: '2.0',
          id: (parsed && parsed.id) || 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify(fallback, null, 2) }],
            isError: !fallback.ok
          }
        };
      } else {
        try {
          const res = await fetch('/api/mcp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(parsed)
          });
          const payload = await res.json().catch(() => null);
          if (payload !== null) {
            json = payload;
          } else {
            json = {
              jsonrpc: '2.0',
              id: (parsed && parsed.id) ?? null,
              error: { code: -32603, message: 'HTTP ' + res.status }
            };
          }
        } catch (err) {
          json = {
            jsonrpc: '2.0',
            id: (parsed && parsed.id) ?? null,
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : 'Unable to reach /api/mcp'
            }
          };
        }
      }

      const elapsed = (performance.now() - started).toFixed(1) + 'ms';
      const isMcpError = Boolean(json && (json.error || (json.result && json.result.isError)));
      if (isMcpError) {
        mcpLatencyEl.className = 'pill pill-rose';
        mcpLatencyEl.style.color = '';
        mcpLatencyEl.textContent = 'ERROR · ' + elapsed;
      } else {
        mcpLatencyEl.className = 'mono';
        mcpLatencyEl.style.color = 'var(--emerald)';
        mcpLatencyEl.textContent = elapsed;
      }
      mcpResEl.textContent = JSON.stringify(json, null, 2);
    }

    async function runAllChecks() {
      if (isRunningAll) return;
      isRunningAll = true;
      runAllBtn.disabled = true;
      runAllBtn.setAttribute('aria-busy', 'true');
      runAllIconEl.textContent = '⟳';
      runAllLabelEl.textContent = 'Running…';
      try {
        updateMcpEditor();
        await Promise.all([
          refreshOverview(),
          runCliTab(),
          sendMcp()
        ]);
      } finally {
        isRunningAll = false;
        runAllBtn.disabled = false;
        runAllBtn.removeAttribute('aria-busy');
        runAllIconEl.textContent = '▶';
        runAllLabelEl.textContent = 'Run All Checks';
      }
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

    workspaceEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void runAllChecks();
      }
    });

    runAllBtn.addEventListener('click', () => {
      void runAllChecks();
    });

    void runAllChecks();
  </script>
</body>
</html>`;
}
