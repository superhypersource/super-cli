import { readFileSync } from "node:fs";
import { CLI_NAME, CLI_VERSION } from "../core/runtime.ts";
import { CORE_TOOLS } from "../core/tools.ts";

export type MissionControlMode = "live" | "demo";

export interface RenderMissionControlOptions {
  mode?: MissionControlMode;
  csrfToken?: string;
}

const VENDORED_TOKENS_CSS = readFileSync(
  new URL("./super-cli.tokens.css", import.meta.url),
  "utf8",
);
const MISSION_CONTROL_CSS = readFileSync(
  new URL("./mission-control.css", import.meta.url),
  "utf8",
);
const MISSION_CONTROL_HTML_TEMPLATE = readFileSync(
  new URL("./mission-control.html", import.meta.url),
  "utf8",
);
const MISSION_CONTROL_SCRIPT = readFileSync(
  new URL("./mission-control.js", import.meta.url),
  "utf8",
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

function buildStatusBadges(isDemo: boolean): string {
  if (isDemo) {
    return `<span id="demo-mode-badge" class="pill pill-amber">DEMO MODE</span>
      <span id="mcp-status-pill" class="pill pill-amber">
        <span class="dot-pulse dot-amber"></span>
        MCP: simulated demo
      </span>`;
  }
  return `<span id="mcp-status-pill" class="pill pill-emerald">
        <span class="dot-pulse"></span>
        MCP: connecting…
      </span>`;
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

function renderTemplate(template: string, replacements: Record<string, string>): string {
  let rendered = template;
  for (const [token, value] of Object.entries(replacements)) {
    rendered = rendered.replaceAll(token, () => value);
  }
  return rendered;
}

/**
 * Renders the Stitch-designed Obsidian Precision Mission Control & MCP Inspector HTML
 * from modular vendored token, stylesheet, template, and client script assets.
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

  const modeBootScript = [
    `const MISSION_CONTROL_MODE = ${serializeForScript(mode)};`,
    `const MISSION_CONTROL_VERSION = ${serializeForScript(CLI_VERSION)};`,
    `const IS_DEMO_MODE = MISSION_CONTROL_MODE === 'demo';`,
    demoScriptBlock,
  ]
    .filter(Boolean)
    .join("\n");

  return renderTemplate(MISSION_CONTROL_HTML_TEMPLATE, {
    "{{CSRF_TOKEN}}": safeCsrfToken,
    "{{TITLE}}": safeTitle,
    "{{TOKENS_CSS}}": VENDORED_TOKENS_CSS,
    "{{APP_CSS}}": MISSION_CONTROL_CSS,
    "{{MODE}}": mode,
    "{{CLI_VERSION}}": escapeHtml(CLI_VERSION),
    "{{STATUS_BADGES}}": buildStatusBadges(isDemo),
    "{{WORKSPACE}}": safeWorkspace,
    "{{BACKEND_LABEL}}": isDemo ? "pages-demo" : "phase1-ts",
    "/* {{MODE_BOOT_SCRIPT}} */": modeBootScript,
    "/* {{APP_SCRIPT}} */": MISSION_CONTROL_SCRIPT,
  });
}
