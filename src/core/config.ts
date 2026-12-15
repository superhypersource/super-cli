import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { SECTOR_BLUEPRINTS } from "./forge.ts";
import type {
  LoadedSuperConfig,
  SuperConfig,
  SuperForgeConfig,
  SuperMeshConfig,
  SuperUiConfig,
} from "../types.ts";

export const CONFIG_FILENAME = "super.json";
export const LOCAL_CONFIG_FILENAME = "super.local.json";
export const DEFAULT_UI_PORT = 4173;

const ALLOWED_TOP_LEVEL_KEYS = new Set(["$schema", "ui", "forge", "mesh"]);
const ALLOWED_UI_KEYS = new Set(["port"]);
const ALLOWED_FORGE_KEYS = new Set(["sector", "query", "brand", "out", "execute"]);
const ALLOWED_MESH_KEYS = new Set(["strict", "probe", "orgRoot"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  prefix: string,
  filePath: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      const qualified = prefix ? `${prefix}.${key}` : key;
      throw new Error(`Invalid config in ${filePath}: unknown property "${qualified}".`);
    }
  }
}

function validateNonEmptyString(
  value: unknown,
  field: string,
  filePath: string,
  disallowNullByte = false,
): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid config in ${filePath}: "${field}" must be a non-empty string.`);
  }
  if (disallowNullByte && value.includes("\0")) {
    throw new Error(`Invalid config in ${filePath}: "${field}" must not contain null bytes.`);
  }
  return value.trim();
}

function validateBoolean(value: unknown, field: string, filePath: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Invalid config in ${filePath}: "${field}" must be a boolean.`);
  }
  return value;
}

function validateUiSection(raw: unknown, filePath: string): SuperUiConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid config in ${filePath}: "ui" must be a JSON object.`);
  }
  assertAllowedKeys(raw, ALLOWED_UI_KEYS, "ui", filePath);

  const ui: SuperUiConfig = {};
  if (raw.port !== undefined) {
    if (
      typeof raw.port !== "number" ||
      !Number.isInteger(raw.port) ||
      raw.port < 1 ||
      raw.port > 65535
    ) {
      throw new Error(
        `Invalid config in ${filePath}: "ui.port" must be an integer TCP port between 1 and 65535.`,
      );
    }
    ui.port = raw.port;
  }
  return ui;
}

function validateForgeSection(raw: unknown, filePath: string): SuperForgeConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid config in ${filePath}: "forge" must be a JSON object.`);
  }
  assertAllowedKeys(raw, ALLOWED_FORGE_KEYS, "forge", filePath);

  const forge: SuperForgeConfig = {};
  if (raw.sector !== undefined) {
    const rawSector = validateNonEmptyString(raw.sector, "forge.sector", filePath).toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(SECTOR_BLUEPRINTS, rawSector)) {
      const valid = Object.keys(SECTOR_BLUEPRINTS).join(", ");
      throw new Error(
        `Invalid config in ${filePath}: unknown "forge.sector" "${raw.sector}". Valid sectors: ${valid}.`,
      );
    }
    forge.sector = rawSector;
  }
  if (raw.query !== undefined) {
    forge.query = validateNonEmptyString(raw.query, "forge.query", filePath);
  }
  if (raw.brand !== undefined) {
    forge.brand = validateNonEmptyString(raw.brand, "forge.brand", filePath);
  }
  if (raw.out !== undefined) {
    forge.out = validateNonEmptyString(raw.out, "forge.out", filePath, true);
  }
  if (raw.execute !== undefined) {
    forge.execute = validateBoolean(raw.execute, "forge.execute", filePath);
  }
  return forge;
}

function validateMeshSection(raw: unknown, filePath: string): SuperMeshConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid config in ${filePath}: "mesh" must be a JSON object.`);
  }
  assertAllowedKeys(raw, ALLOWED_MESH_KEYS, "mesh", filePath);

  const mesh: SuperMeshConfig = {};
  if (raw.strict !== undefined) {
    mesh.strict = validateBoolean(raw.strict, "mesh.strict", filePath);
  }
  if (raw.probe !== undefined) {
    mesh.probe = validateBoolean(raw.probe, "mesh.probe", filePath);
  }
  if (raw.orgRoot !== undefined) {
    mesh.orgRoot = validateNonEmptyString(raw.orgRoot, "mesh.orgRoot", filePath, true);
  }
  return mesh;
}

export function validateSuperConfig(raw: unknown, filePath: string): SuperConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid config in ${filePath}: expected a JSON object.`);
  }
  assertAllowedKeys(raw, ALLOWED_TOP_LEVEL_KEYS, "", filePath);

  if (raw.$schema !== undefined) {
    validateNonEmptyString(raw.$schema, "$schema", filePath);
  }

  const config: SuperConfig = {};
  if (raw.ui !== undefined) {
    config.ui = validateUiSection(raw.ui, filePath);
  }
  if (raw.forge !== undefined) {
    config.forge = validateForgeSection(raw.forge, filePath);
  }
  if (raw.mesh !== undefined) {
    config.mesh = validateMeshSection(raw.mesh, filePath);
  }
  return config;
}

async function readAndValidateConfigFile(filePath: string): Promise<SuperConfig> {
  const rawText = await readFile(filePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${filePath}: ${detail}`);
  }
  return validateSuperConfig(parsed, filePath);
}

function mergeSuperConfigs(base: SuperConfig, override: SuperConfig): SuperConfig {
  return {
    ...(base.ui || override.ui ? { ui: { ...base.ui, ...override.ui } } : {}),
    ...(base.forge || override.forge ? { forge: { ...base.forge, ...override.forge } } : {}),
    ...(base.mesh || override.mesh ? { mesh: { ...base.mesh, ...override.mesh } } : {}),
  };
}

/**
 * Collects directories from startDir upward to the repository root (.git boundary)
 * or filesystem root, returned in outermost-to-innermost order.
 */
async function collectSearchDirs(startDir: string): Promise<string[]> {
  const dirs: string[] = [];
  let current = resolve(startDir);

  while (true) {
    dirs.push(current);
    if (await pathExists(resolve(current, ".git"))) {
      break;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return dirs.reverse();
}

/**
 * Discovers and loads `super.json` and optional `super.local.json` from targetDir
 * up to the repository root. Precedence: inner dirs override outer dirs, and
 * `super.local.json` overrides `super.json` within each directory.
 */
export async function loadProjectConfig(targetDir: string): Promise<LoadedSuperConfig> {
  const searchDirs = await collectSearchDirs(targetDir);
  let merged: SuperConfig = {};
  const sources: string[] = [];

  for (const dir of searchDirs) {
    for (const filename of [CONFIG_FILENAME, LOCAL_CONFIG_FILENAME]) {
      const candidate = resolve(dir, filename);
      if (await pathExists(candidate)) {
        const parsed = await readAndValidateConfigFile(candidate);
        merged = mergeSuperConfigs(merged, parsed);
        sources.push(candidate);
      }
    }
  }

  return {
    config: merged,
    sources,
  };
}

export function resolveUiPort(
  explicitPort: number | undefined,
  config: SuperConfig,
): number {
  return explicitPort ?? config.ui?.port ?? DEFAULT_UI_PORT;
}
