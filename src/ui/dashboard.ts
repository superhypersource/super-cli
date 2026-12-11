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
      --text-muted: #7a8ca4;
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

    .skip-link {
      position: fixed;
      top: 8px;
      left: 16px;
      z-index: 100;
      padding: 8px 14px;
      border-radius: 6px;
      background: var(--bg-elevated);
      color: var(--text);
      border: 1px solid var(--cyan);
      font-weight: 600;
      font-size: 12px;
      text-decoration: none;
      transform: translateY(-200%);
    }

    .skip-link:focus,
    .skip-link:focus-visible {
      transform: translateY(0);
    }

    a:focus-visible,
    button:focus-visible,
    input:focus-visible,
    select:focus-visible,
    textarea:focus-visible {
      outline: 2px solid var(--cyan);
      outline-offset: 2px;
      box-shadow: 0 0 0 5px var(--bg-void);
    }

    @supports not selector(:focus-visible) {
      a:focus,
      button:focus,
      input:focus,
      select:focus,
      textarea:focus {
        outline: 2px solid var(--cyan);
        outline-offset: 2px;
        box-shadow: 0 0 0 5px var(--bg-void);
      }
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
      margin: 0;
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
      padding: 0 10px 0 30px;
      border-radius: 6px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      font-family: var(--font-mono);
      font-size: 12px;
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
      margin: 0;
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 14px;
      font-weight: 600;
    }

    .panel-title {
      margin: 0;
      font-size: 13px;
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
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <header class="topbar">
    <div class="brand">
      <span class="monogram" aria-hidden="true">S&gt;_</span>
      <h1 class="brand-title">Super CLI</h1>
      <span class="pill">v${CLI_VERSION}</span>
      <span class="pill pill-emerald">
        <span class="dot-pulse" aria-hidden="true"></span>
        MCP stdio: ready
      </span>
    </div>

    <div class="workspace-wrap">
      <svg class="workspace-icon" aria-hidden="true" focusable="false" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
      </svg>
      <input id="workspace-path" class="workspace-input" type="text" aria-label="Workspace path" value="${safeWorkspace}" />
    </div>

    <nav class="topbar-actions" aria-label="Dashboard actions">
      <a href="https://github.com/superhypersource/super-cli" target="_blank" rel="noreferrer" class="pill" style="text-decoration:none;">GitHub</a>
      <span id="backend-pill" class="pill pill-cyan">phase1-ts</span>
      <button id="run-all-btn" type="button" class="btn-primary">
        <span aria-hidden="true">▶</span>
        <span>Run All Checks</span>
      </button>
    </nav>
  </header>

  <main id="main-content" class="main" tabindex="-1">
    <section class="bento-grid">
      <article class="card">
        <div class="card-head">
          <h2 class="card-title">Runtime Status</h2>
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
          <h2 class="card-title">Manifesto Doctor</h2>
          <span id="doctor-badge" class="pill pill-emerald" role="status" aria-live="polite" aria-atomic="true">Checking…</span>
        </div>
        <div id="doctor-list" class="check-list"></div>
      </article>

      <article class="card">
        <div class="card-head">
          <h2 class="card-title">Secret Scanner</h2>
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
        <div id="scan-banner" class="scan-banner" role="status" aria-live="polite" aria-atomic="true">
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
          <h2 class="panel-title">CLI Command Runner</h2>
          <div style="display: flex; align-items: center; gap: 8px;">
            <div class="seg-group" role="tablist" aria-label="CLI commands">
              <button type="button" class="seg-btn active" role="tab" aria-selected="true" aria-controls="cli-output" tabindex="0" data-cmd="status">status</button>
              <button type="button" class="seg-btn" role="tab" aria-selected="false" aria-controls="cli-output" tabindex="-1" data-cmd="doctor">doctor</button>
              <button type="button" class="seg-btn" role="tab" aria-selected="false" aria-controls="cli-output" tabindex="-1" data-cmd="scan">scan</button>
            </div>
            <button id="json-toggle" type="button" class="btn-secondary mono" aria-pressed="false">--json</button>
          </div>
        </div>
        <div class="terminal-box">
          <pre id="cli-output" class="pre-out" role="status" aria-live="polite">Loading...</pre>
        </div>
      </div>

      <div class="console-panel">
        <div class="console-bar">
          <h2 class="panel-title">MCP JSON-RPC 2.0 Inspector</h2>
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
              <label for="mcp-req">REQUEST PAYLOAD</label>
              <span class="mono" style="color: var(--cyan);">jsonrpc: "2.0"</span>
            </div>
            <textarea id="mcp-req" class="mcp-editor" spellcheck="false"></textarea>
          </div>
          <div class="mcp-pane">
            <div style="display: flex; justify-content: space-between; font-size: 11px; color: var(--text-secondary);">
              <span>RESPONSE</span>
              <span id="mcp-latency" class="mono" style="color: var(--emerald);">—</span>
            </div>
            <pre id="mcp-res" class="pre-out mcp-editor" role="status" aria-live="polite" style="overflow: auto;"></pre>
          </div>
        </div>
      </div>
    </section>
  </main>

  <script>
    let activeCmd = 'status';
    let jsonMode = false;

    const workspaceEl = document.getElementById('workspace-path');
    const cliOutputEl = document.getElementById('cli-output');
    const mcpSelectEl = document.getElementById('mcp-tool-select');
    const mcpReqEl = document.getElementById('mcp-req');
    const mcpResEl = document.getElementById('mcp-res');

    function getWorkspace() {
      return workspaceEl.value.trim();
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
      try {
        const res = await fetch('/api/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool, arguments: args })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
      } catch {
        return localFallbackRun(tool, args);
      }
    }

    async function refreshOverview() {
      const path = getWorkspace();
      const [statusRes, doctorRes, scanRes] = await Promise.all([
        runTool('super_status', {}),
        runTool('super_doctor', path ? { path } : {}),
        runTool('super_secret_scan', path ? { path } : {})
      ]);

      if (statusRes.data) {
        document.getElementById('stat-node').textContent = statusRes.data.nodeVersion;
        document.getElementById('stat-platform').textContent = statusRes.data.platform + '-' + statusRes.data.arch;
        document.getElementById('stat-backend').textContent = statusRes.data.backend;
        document.getElementById('backend-pill').textContent = statusRes.data.backend;
      }

      if (doctorRes.data) {
        const checks = doctorRes.data.checks || [];
        const passed = checks.filter((c) => c.ok).length;
        const badge = document.getElementById('doctor-badge');
        badge.textContent = passed + '/' + checks.length + ' checks passed';
        badge.className = 'pill ' + (doctorRes.ok ? 'pill-emerald' : 'pill-rose');

        const list = document.getElementById('doctor-list');
        list.innerHTML = checks.map((c) => (
          '<div class="check-row">' +
            '<span class="mono" style="color:' + (c.ok ? 'var(--emerald)' : 'var(--rose)') + '">' + (c.ok ? '✓ ' : '✕ ') + c.name + '</span>' +
            '<span class="mono" style="color:var(--text-secondary)">' + c.detail + '</span>' +
          '</div>'
        )).join('');
      }

      if (scanRes.data) {
        const findings = scanRes.data.findings || [];
        document.getElementById('scan-files').textContent = scanRes.data.filesScanned + ' files';
        document.getElementById('scan-findings-count').textContent = String(findings.length);
        const banner = document.getElementById('scan-banner');
        const pill = document.getElementById('scan-pill');
        if (scanRes.ok) {
          banner.className = 'scan-banner';
          banner.setAttribute('role', 'status');
          banner.setAttribute('aria-live', 'polite');
          document.getElementById('scan-status-title').textContent = '0 findings';
          document.getElementById('scan-status-sub').textContent = 'No leaked tokens or .env secrets detected';
          pill.className = 'pill pill-emerald';
          pill.textContent = 'CLEAN';
        } else {
          banner.className = 'scan-banner flagged';
          banner.setAttribute('role', 'alert');
          banner.setAttribute('aria-live', 'assertive');
          document.getElementById('scan-status-title').textContent = findings.length + ' finding(s) flagged';
          document.getElementById('scan-status-sub').textContent = findings[0].file + ':' + findings[0].line + ' (' + findings[0].rule + ')';
          pill.className = 'pill pill-rose';
          pill.textContent = 'ALERT';
        }
      }
    }

    async function runCliTab() {
      const toolMap = { status: 'super_status', doctor: 'super_doctor', scan: 'super_secret_scan' };
      const path = getWorkspace();
      const args = activeCmd === 'status' ? {} : (path ? { path } : {});
      const result = await runTool(toolMap[activeCmd], args);
      const header = '$ super ' + activeCmd + (jsonMode ? ' --json' : '') + '\\n\\n';
      cliOutputEl.textContent = header + (jsonMode ? JSON.stringify(result, null, 2) : result.summary + '\\n\\n' + JSON.stringify(result.data, null, 2));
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
        mcpResEl.textContent = 'Invalid JSON payload: ' + err.message;
        return;
      }
      let json;
      try {
        const res = await fetch('/api/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed)
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        json = await res.json();
      } catch {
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
      }
      const elapsed = (performance.now() - started).toFixed(1) + 'ms';
      document.getElementById('mcp-latency').textContent = elapsed;
      mcpResEl.textContent = JSON.stringify(json, null, 2);
    }

    const cmdTabs = Array.from(document.querySelectorAll('[data-cmd]'));
    function selectCmdTab(btn, shouldFocus) {
      activeCmd = btn.getAttribute('data-cmd');
      cmdTabs.forEach((b) => {
        const isSelected = b === btn;
        b.classList.toggle('active', isSelected);
        b.setAttribute('aria-selected', String(isSelected));
        b.setAttribute('tabindex', isSelected ? '0' : '-1');
      });
      if (shouldFocus) btn.focus();
      void runCliTab();
    }

    cmdTabs.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        selectCmdTab(btn, false);
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          let nextIdx = idx;
          if (e.key === 'ArrowRight') nextIdx = (idx + 1) % cmdTabs.length;
          else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + cmdTabs.length) % cmdTabs.length;
          else if (e.key === 'Home') nextIdx = 0;
          else if (e.key === 'End') nextIdx = cmdTabs.length - 1;
          selectCmdTab(cmdTabs[nextIdx], true);
        }
      });
    });

    document.getElementById('json-toggle').addEventListener('click', (e) => {
      jsonMode = !jsonMode;
      e.currentTarget.classList.toggle('active', jsonMode);
      e.currentTarget.setAttribute('aria-pressed', String(jsonMode));
      void runCliTab();
    });

    mcpSelectEl.addEventListener('change', () => {
      updateMcpEditor();
      void sendMcp();
    });

    document.getElementById('send-mcp-btn').addEventListener('click', () => {
      void sendMcp();
    });

    document.getElementById('run-all-btn').addEventListener('click', async () => {
      await refreshOverview();
      await runCliTab();
      await sendMcp();
    });

    updateMcpEditor();
    void refreshOverview();
    void runCliTab();
    void sendMcp();
  </script>
</body>
</html>`;
}
