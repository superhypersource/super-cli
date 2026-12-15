import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";
import { mergeDescribedBy } from "../src/ui/formA11y.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

test("super-cli form-a11y static audit passes with 0 violations", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(ROOT, "scripts", "check-form-a11y.mjs")],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.match(output, /\[check-form-a11y\] OK/);
  assert.match(output, /0 violations/);
});

test("Mission Control HTML binds role='alert' error panels and dynamic form descriptions via aria-invalid and aria-describedby", () => {
  const html = renderMissionControlHtml("/tmp/demo-workspace", {
    mode: "live",
    csrfToken: "csrf-test",
  });
  assert.ok(html.includes('id="cli-error-panel"'));
  assert.ok(html.includes('id="mcp-error-panel"'));
  assert.ok(html.includes('id="mcp-resource-error-panel"'));
  assert.ok(html.includes("function setFieldError(el, errorId)"));
  assert.ok(html.includes("function clearFieldError(el, errorId)"));
  assert.ok(html.includes("bindFieldDescription(checkbox, desc.id)"));
  assert.ok(html.includes("bindFieldDescription(input, desc.id)"));
  assert.ok(html.includes("el.setAttribute('aria-invalid', 'true')"));
  assert.ok(html.includes("el.setAttribute('aria-describedby', merged)"));
});

test("formA11y mergeDescribedBy merges and deduplicates ARIA IDREF tokens", () => {
  assert.equal(
    mergeDescribedBy("mcp-arg-scan-path-desc", "mcp-error-panel", "mcp-arg-scan-path-desc", undefined),
    "mcp-arg-scan-path-desc mcp-error-panel"
  );
  assert.equal(mergeDescribedBy("", null, undefined, false), undefined);
});
