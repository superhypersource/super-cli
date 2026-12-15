import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import type { McpServerSpawnSpec } from "../../src/mcp/client.ts";
import { resolveNodeServerSpec } from "../../src/mcp/orchestrator.ts";

export const SUPER_CLI_ROOT = resolve(import.meta.dirname, "..", "..");

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the workspace root containing sibling repositories for opt-in
 * cross-repo integration tests.
 *
 * Requires SUPER_MESH_ORG_ROOT unless invoked via `npm run test:integration`,
 * in which case it defaults to the parent directory of `super-cli`.
 */
export function resolveIntegrationOrgRoot(): string {
  const configured = process.env.SUPER_MESH_ORG_ROOT?.trim();
  if (configured) {
    return resolve(configured);
  }

  if (process.env.npm_lifecycle_event === "test:integration") {
    return resolve(SUPER_CLI_ROOT, "..");
  }

  assert.fail(
    "Cross-repo integration tests require SUPER_MESH_ORG_ROOT=/path/to/workspace " +
      "(or run via `npm run test:integration`, which defaults to the parent directory of super-cli).",
  );
}

/**
 * Asserts that a sibling repository directory and its runnable MCP server
 * entrypoint exist under `orgRoot`, failing loudly with actionable instructions
 * instead of silently skipping.
 */
export async function requireSiblingServerSpec(
  nodeName: string,
  orgRoot: string,
): Promise<{ dir: string; spec: McpServerSpawnSpec }> {
  const dir = resolve(orgRoot, nodeName);
  const dirPresent = await pathExists(dir);
  assert.ok(
    dirPresent,
    `Missing required sibling repository "${nodeName}" at ${dir}. ` +
      `Clone superhypersource/${nodeName} into ${orgRoot} or set SUPER_MESH_ORG_ROOT=/path/to/workspace.`,
  );

  const spec = await resolveNodeServerSpec(nodeName, dir);
  assert.ok(
    spec,
    `Sibling repository "${nodeName}" exists at ${dir}, but has no runnable MCP server entrypoint. ` +
      `Ensure ${nodeName} is built/installed before running \`npm run test:integration\`.`,
  );

  return { dir, spec };
}
