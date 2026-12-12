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

function setMetricTone(el, tone) {
  if (!el) return;
  el.classList.remove('text-accent', 'text-error');
  if (tone === 'accent') {
    el.classList.add('text-accent');
  } else if (tone === 'error') {
    el.classList.add('text-error');
  }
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
      textCol.className = 'form-check-copy';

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
  setMetricTone(parityEl, 'accent');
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
    nameDiv.className = 'resource-name';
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
      clientInfo: { name: 'super-cli-mission-control', version: MISSION_CONTROL_VERSION }
    }
  });

  if (!initRes.ok || initRes.json.error) {
    const title = !initRes.ok ? (initRes.errorTitle || 'MCP Initialize Error') : ('JSON-RPC Error (' + initRes.json.error.code + ')');
    const code = !initRes.ok ? (initRes.errorCode || 'ERROR') : ('RPC ' + initRes.json.error.code);
    const msg = !initRes.ok ? (initRes.errorMessage || 'Failed to initialize MCP session') : initRes.json.error.message;
    setMcpStatusPill('error', 'MCP: error');
    const parityEl = document.getElementById('stat-parity');
    parityEl.textContent = 'ERROR';
    setMetricTone(parityEl, 'error');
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
    setMetricTone(parityEl, 'error');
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

  const backendEl = document.getElementById('stat-backend');
  if (statusOut.ok && statusOut.payload && statusOut.payload.data) {
    const d = statusOut.payload.data;
    document.getElementById('stat-node').textContent = d.nodeVersion;
    document.getElementById('stat-platform').textContent = d.platform + '-' + d.arch;
    backendEl.textContent = d.backend;
    setMetricTone(backendEl, 'accent');
    document.getElementById('backend-pill').textContent = d.backend;
  } else if (!statusOut.ok) {
    backendEl.textContent = 'ERROR';
    setMetricTone(backendEl, 'error');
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
        '<span class="mono ' + (c.ok ? 'text-accent' : 'text-error') + '">' + (c.ok ? '✓ ' : '✕ ') + escapeHtmlClient(c.name) + '</span>' +
        '<span class="mono text-muted-secondary">' + escapeHtmlClient(c.detail) + '</span>' +
      '</div>'
    )).join('');
  } else if (!doctorOut.ok) {
    doctorBadge.textContent = doctorOut.errorCode || 'ERROR';
    doctorBadge.className = 'pill pill-rose';
    doctorList.innerHTML = '<div class="check-row"><span class="mono text-error">✕ ' + escapeHtmlClient(doctorOut.errorMessage || 'Doctor failed') + '</span></div>';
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
  const header = '$ super ' + cmdLabel + (jsonMode ? ' --json' : '') + '\n\n';

  if (!outcome.ok) {
    showErrorPanel('cli', outcome.errorTitle || 'CLI Error', outcome.errorCode || 'ERROR', outcome.errorMessage || 'Command failed');
    cliOutputEl.textContent = header + 'Error: ' + (outcome.errorMessage || 'Request failed');
    return;
  }

  const result = outcome.payload;
  cliOutputEl.textContent = header + (jsonMode
    ? JSON.stringify(result, null, 2)
    : (result.summary + '\n\n' + JSON.stringify(result.data, null, 2)));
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

async function bootstrap() {
  const discovered = await discoverCapabilities();
  await refreshOverview();
  if (discovered && discoveredTools.length > 0) {
    await runCliTab();
    await sendMcp();
  }
}

void bootstrap();
