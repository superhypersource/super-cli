#!/usr/bin/env node
/**
 * CI form-accessibility static audit for super-cli Mission Control UI.
 *
 * Checks rendered Mission Control HTML (live and demo modes) and source script:
 * 1. Every <input>, <select>, and <textarea> has an accessible name
 *    (explicit <label for="...">, wrapping <label>, aria-label, or aria-labelledby).
 * 2. Every role="alert" error panel is programmatically bound via aria-describedby
 *    and aria-invalid in the dashboard script.
 * 3. Dynamic schema form descriptions (.form-desc) are bound to inputs via aria-describedby.
 */
import fs from "node:fs";
import path from "node:path";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const DASHBOARD_PATH = path.join(ROOT, "src", "ui", "dashboard.ts");

const violations = [];
let totalControls = 0;

function auditRenderedHtml(label, html) {
  const labelForIds = new Set();
  const labelRe = /<label\b[^>]*\bfor\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let lm;
  while ((lm = labelRe.exec(html)) !== null) {
    labelForIds.add(lm[1]);
  }

  const controlRe = /<(input|select|textarea)\b([^>]*)>/gi;
  let cm;
  while ((cm = controlRe.exec(html)) !== null) {
    const tag = cm[1].toLowerCase();
    const attrs = cm[2] || "";
    if (tag === "input" && /\btype\s*=\s*["'](hidden|submit|button|reset|image)["']/i.test(attrs)) {
      continue;
    }
    totalControls += 1;
    const hasAriaLabel = /\baria-label(?:ledby)?\s*=\s*["'][^"']+["']/i.test(attrs);
    const idMatch = attrs.match(/\bid\s*=\s*["']([^"']+)["']/i);
    const hasExplicitLabel = idMatch ? labelForIds.has(idMatch[1]) : false;

    if (!hasAriaLabel && !hasExplicitLabel) {
      violations.push(
        `${label}: <${tag}${idMatch ? ` id="${idMatch[1]}"` : ""}> lacks accessible label`
      );
    }
  }

  const alertRe = /<div\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*\brole\s*=\s*["']alert["'][^>]*>/gi;
  let am;
  while ((am = alertRe.exec(html)) !== null) {
    const alertId = am[1];
    if (!html.includes("setFieldError") || !html.includes("aria-invalid") || !html.includes("aria-describedby")) {
      violations.push(`${label}: role="alert" #${alertId} is not wired with aria-invalid / aria-describedby`);
    }
  }
}

auditRenderedHtml("dashboard(live)", renderMissionControlHtml("/tmp/workspace", { mode: "live", csrfToken: "test-token" }));
auditRenderedHtml("dashboard(demo)", renderMissionControlHtml("/tmp/workspace", { mode: "demo" }));

const dashboardSrc = fs.readFileSync(DASHBOARD_PATH, "utf8");
if (!dashboardSrc.includes("bindFieldDescription(checkbox, desc.id)")) {
  violations.push("src/ui/dashboard.ts: dynamic boolean checkbox description is not bound via bindFieldDescription");
}
if (!dashboardSrc.includes("bindFieldDescription(input, desc.id)")) {
  violations.push("src/ui/dashboard.ts: dynamic input description is not bound via bindFieldDescription");
}

if (violations.length > 0) {
  console.error(`[check-form-a11y] FAIL: ${violations.length} violation(s) found:`);
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(
  `[check-form-a11y] OK: audited ${totalControls} rendered form controls across live & demo Mission Control with 0 violations.`
);
