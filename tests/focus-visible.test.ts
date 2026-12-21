import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";
import { createUiServer } from "../src/ui/server.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");

function hasPythonPlaywright(): boolean {
  const res = spawnSync("python3", ["-c", "import playwright.sync_api"], {
    stdio: "ignore",
    timeout: 5000,
  });
  return res.status === 0;
}

function runAsync(command: string, args: string[], timeoutMs = 30000): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      rejectRun(new Error(`Timed out after ${timeoutMs}ms\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on("error", (err) => { clearTimeout(timer); rejectRun(err); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ status: code, stdout, stderr });
    });
  });
}

test("super-cli dashboard defines --shs-color-accent-focus and :focus-visible ring contract without bare outline: none", () => {
  const dashboardSrc = readFileSync(resolve(REPO_ROOT, "src/ui/dashboard.ts"), "utf8");
  const renderedHtml = renderMissionControlHtml(REPO_ROOT, { mode: "demo" });

  assert.match(
    dashboardSrc,
    /--shs-color-accent-focus\s*:/,
    "src/ui/dashboard.ts must declare --shs-color-accent-focus",
  );
  assert.match(
    renderedHtml,
    /--shs-color-accent-focus\s*:/,
    "Rendered Mission Control HTML must include --shs-color-accent-focus",
  );
  assert.match(renderedHtml, /:focus-visible/, "Rendered HTML must define :focus-visible rules");
  assert.match(renderedHtml, /\.shs-focus-ring:focus-visible/, "Rendered HTML must expose .shs-focus-ring:focus-visible");
  assert.match(
    renderedHtml,
    /outline\s*:\s*2px\s+solid\s+var\(--shs-color-accent-focus\)\s*;/,
    "Rendered HTML must declare 2px solid var(--shs-color-accent-focus) outline",
  );
  assert.match(renderedHtml, /outline-offset\s*:\s*2px\s*;/, "Rendered HTML must declare 2px outline-offset");
  assert.match(renderedHtml, /\.btn-primary:focus-visible/, ".btn-primary must have :focus-visible rule");
  assert.match(renderedHtml, /\.btn-secondary:focus-visible/, ".btn-secondary must have :focus-visible rule");
  assert.match(renderedHtml, /\.mcp-select:focus-visible/, ".mcp-select must have :focus-visible rule");

  const violations: string[] = [];
  const lines = dashboardSrc.split("\n");
  lines.forEach((line, idx) => {
    const hasBareOutlineNone =
      /\boutline\s*:\s*(?:none|0|['"]none['"])\b/i.test(line) ||
      /\bfocus:outline-none\b/.test(line);
    if (hasBareOutlineNone && !/:focus-visible|focus-visible:/.test(line)) {
      violations.push(`src/ui/dashboard.ts:${idx + 1}: ${line.trim()}`);
    }
  });

  assert.deepEqual(
    violations,
    [],
    `Found bare outline: none without :focus-visible:\n${violations.join("\n")}`,
  );
});

test("super-cli Playwright keyboard Tab navigation renders 2px solid :focus-visible ring across dashboard controls", async (t) => {
  if (!hasPythonPlaywright()) {
    t.skip("Playwright browser runtime not installed in this environment");
    return;
  }

  const server = createUiServer({
    cwd: REPO_ROOT,
    backend: createRuntimeBackend(),
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const pyScript = `
import json, sys
from playwright.sync_api import sync_playwright

url = sys.argv[1]
screenshot_path = sys.argv[2] if len(sys.argv) > 2 else ""

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(url) or route.request.url.startswith("data:") else route.abort())
    page.goto(url, wait_until="domcontentloaded")
    page.wait_for_selector(".workspace-input", timeout=10000)

    # Mouse click on a primary button should NOT trigger persistent focus ring
    btn = page.locator(".btn-primary").first
    btn.click()
    mouse_style = btn.evaluate("el => { const s = getComputedStyle(el); return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth }; }")
    assert mouse_style["outlineStyle"] == "none", f"Mouse click triggered focus ring: {mouse_style}"

    # Keyboard Tab traversal across inputs, buttons, select, and textarea
    checked = []
    seen_tags = set()
    page.evaluate("() => { document.activeElement?.blur(); }")
    for _ in range(18):
        page.keyboard.press("Tab")
        info = page.evaluate("""() => {
            const el = document.activeElement;
            if (!el || el === document.body) return null;
            const s = getComputedStyle(el);
            return {
                tag: el.tagName.toLowerCase(),
                cls: el.className || "",
                outlineStyle: s.outlineStyle,
                outlineWidth: s.outlineWidth,
                outlineOffset: s.outlineOffset,
            };
        }""")
        if info:
            assert info["outlineStyle"] == "solid", f"Expected solid focus ring on {info}"
            assert info["outlineWidth"] == "2px", f"Expected 2px focus ring width on {info}"
            assert info["outlineOffset"] == "2px", f"Expected 2px outline offset on {info}"
            checked.append(info)
            seen_tags.add(info["tag"])
            if screenshot_path and "btn-primary" in str(info["cls"]):
                page.screenshot(path=screenshot_path)

    assert len(checked) >= 6, f"Expected at least 6 focusable controls, checked {len(checked)}"
    assert "input" in seen_tags, f"Expected input focus verification, got {seen_tags}"
    assert "button" in seen_tags, f"Expected button focus verification, got {seen_tags}"
    assert "select" in seen_tags, f"Expected select focus verification, got {seen_tags}"

    print(json.dumps({"checkedCount": len(checked), "tags": sorted(seen_tags)}))
    browser.close()
`;

  try {
    const screenshotArg = process.env.FOCUS_RING_SCREENSHOT || "";
    const args = ["-c", pyScript, baseUrl];
    if (screenshotArg) args.push(screenshotArg);
    const res = await runAsync("python3", args, 30000);
    assert.equal(res.status, 0, `Playwright focus-ring test failed:\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
