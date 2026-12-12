import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { access, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import type { CommandRunnerOptions } from "../types.ts";
import { isPathWithinBase, resolveRealPath } from "./paths.ts";

export type { CommandRunnerOptions };

function sanitizeEnvValue(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

const execFileAsync = promisify(execFile);

export const ALLOWED_LICENSES = new Set(["mit", "apache-2.0", "bsd-3-clause"]);
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
export const DEFAULT_COMMAND_MAX_BUFFER = 1024 * 1024;
export const DEFAULT_CONFIRM_TOKEN_TTL_MS = 10 * 60 * 1000;
export const MAX_CONFIRM_TOKEN_TTL_MS = 60 * 60 * 1000;

export interface SectorBlueprint {
  id: string;
  label: string;
  searchQuery: string;
  repostitchPreset: string;
  devstackPack: string;
  recommendedModules: string[];
  defaultLocale: string;
  primaryColor: string;
}

export const SECTOR_BLUEPRINTS: Record<string, SectorBlueprint> = {
  retail: {
    id: "retail",
    label: "Retail & Local Commerce (POS + Inventory + WhatsApp Store)",
    searchQuery: "pos inventory billing react express",
    repostitchPreset: "saas",
    devstackPack: "dukaan-box",
    recommendedModules: ["Storefront UI", "Inventory & Billing API", "Low-Stock Alert Agent"],
    defaultLocale: "hi-IN",
    primaryColor: "#F59E0B",
  },
  healthcare: {
    id: "healthcare",
    label: "Healthcare & Clinics (Appointments + EMR + Offline AI Receptionist)",
    searchQuery: "clinic appointment booking patient fastapi",
    repostitchPreset: "ai-workspace",
    devstackPack: "clinic-box",
    recommendedModules: ["Appointment Portal", "Patient Records API", "Local Ollama Receptionist"],
    defaultLocale: "hi-IN",
    primaryColor: "#06B6D4",
  },
  realestate: {
    id: "realestate",
    label: "Real Estate & Local Agencies (Listings + Lead CRM + AI Qualifier)",
    searchQuery: "real estate listing crm dashboard nextjs",
    repostitchPreset: "marketplace",
    devstackPack: "web-starter",
    recommendedModules: ["Property Showcase", "Lead CRM API", "AI Lead Qualifier"],
    defaultLocale: "en-IN",
    primaryColor: "#8B5CF6",
  },
  coaching: {
    id: "coaching",
    label: "Education & Coaching (Student Portal + Notes RAG + Doubt Tutor)",
    searchQuery: "lms student portal quiz notes rag",
    repostitchPreset: "ai-workspace",
    devstackPack: "coaching-box",
    recommendedModules: ["Student Portal UI", "Notes & Quiz API", "AI Doubt Solver"],
    defaultLocale: "hi-IN",
    primaryColor: "#A855F7",
  },
  enterprise: {
    id: "enterprise",
    label: "Enterprise & Operations (Multi-Tenant Admin + Analytics + Webhooks)",
    searchQuery: "admin dashboard analytics multi-tenant erp",
    repostitchPreset: "saas",
    devstackPack: "fullstack-modern",
    recommendedModules: ["Operator Dashboard", "Telemetry & Webhook API", "Container Stack"],
    defaultLocale: "en-IN",
    primaryColor: "#10B981",
  },
};

export interface CandidateRepo {
  fullName: string;
  license?: { spdx_id?: string | null; key?: string | null } | string | null;
  stargazersCount?: number;
  url?: string;
}

export interface StagedVerificationResult {
  ok: boolean;
  summary?: string;
  data?: unknown;
}

export interface ForgeInput {
  sector?: string;
  query?: string;
  brand?: string;
  outDir?: string;
  orgRoot: string;
  workspaceRoot?: string;
  execute?: boolean;
  confirmToken?: string;
  allowOverwrite?: boolean;
  commandTimeoutMs?: number;
  commandMaxBuffer?: number;
  signal?: AbortSignal;
  nowMs?: number;
  confirmTokenTtlMs?: number;
  verifyStaged?: (stagedDir: string) => Promise<StagedVerificationResult>;
}

export interface ForgePlan {
  planDigest: string;
  confirmToken: string;
  expiresAt: string;
  workspaceRoot: string;
  targetOutDir?: string;
  allowOverwrite: boolean;
  plannedCommands: {
    searchCommand: string;
    forkCommandTemplate: string;
    devstackCommand: string;
  };
  filesystemTargets: string[];
}

export interface ForgeRollbackReport {
  rolledBackStaging: boolean;
  targetOutDirClean: boolean;
  completedRemoteForks: string[];
  manualCleanupCommands: string[];
}

export interface ForgeForkTarget {
  repo: string;
  forkCommand: string;
  status: string;
  error?: string;
}

export interface ForgePipelineResult {
  mode: "dry-run" | "executed";
  sector: SectorBlueprint;
  brandName: string;
  plan: ForgePlan;
  stages: {
    discoverAndFork: {
      searchCommand: string;
      forkTargets: ForgeForkTarget[];
      error?: string;
    };
    stitchAssembly: {
      repostitchRoot: string;
      preset: string;
      whiteLabelEnv: Record<string, string>;
      writtenManifest?: string;
    };
    containerize: {
      devstackCommand: string;
      pack: string;
      executed: boolean;
      outputDir?: string;
      error?: string;
    };
  };
  rollback?: ForgeRollbackReport;
  verification?: unknown;
}

export type ForgeErrorCode =
  | "APPROVAL_REQUIRED"
  | "INVALID_CONFIRM_TOKEN"
  | "CONFIRM_TOKEN_MISMATCH"
  | "CONFIRM_TOKEN_EXPIRED"
  | "PATH_OUTSIDE_WORKSPACE"
  | "TARGET_DIR_NOT_EMPTY"
  | "STAGE1_DISCOVERY_FAILED"
  | "STAGE1_FORK_FAILED"
  | "STAGE3_CONTAINERIZE_FAILED"
  | "POST_EXECUTION_VERIFICATION_FAILED";

export class ForgePipelineError extends Error {
  readonly code: ForgeErrorCode;
  readonly stage: string;
  readonly report?: Partial<ForgePipelineResult>;

  constructor(
    code: ForgeErrorCode,
    stage: string,
    message: string,
    report?: Partial<ForgePipelineResult>,
  ) {
    super(message);
    this.name = "ForgePipelineError";
    this.code = code;
    this.stage = stage;
    this.report = report;
  }
}

export interface CommandRunner {
  (
    cmd: string,
    args: string[],
    cwdOrOptions?: string | CommandRunnerOptions,
  ): Promise<{ stdout: string; stderr: string }>;
}

export async function defaultCommandRunner(
  cmd: string,
  args: string[],
  cwdOrOptions?: string | CommandRunnerOptions,
): Promise<{ stdout: string; stderr: string }> {
  const opts: CommandRunnerOptions =
    typeof cwdOrOptions === "string" ? { cwd: cwdOrOptions } : (cwdOrOptions ?? {});
  const timeoutMs =
    typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_COMMAND_TIMEOUT_MS;
  const maxBuffer =
    typeof opts.maxBuffer === "number" && Number.isFinite(opts.maxBuffer) && opts.maxBuffer > 0
      ? opts.maxBuffer
      : DEFAULT_COMMAND_MAX_BUFFER;

  const timeoutController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, timeoutMs);
  timer.unref();

  const signal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const res = await execFileAsync(cmd, args, {
      cwd: opts.cwd,
      maxBuffer,
      signal,
      killSignal: "SIGTERM",
    });
    return { stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") };
  } catch (err) {
    if (timedOut) {
      throw new Error(`Command "${cmd}" timed out after ${timeoutMs}ms`);
    }
    if (opts.signal?.aborted) {
      throw new Error(`Command "${cmd}" aborted by caller signal`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function findSectorBlueprint(sector?: string): SectorBlueprint {
  const key = (sector || "retail").trim().toLowerCase();
  const blueprint = SECTOR_BLUEPRINTS[key];
  if (!blueprint) {
    const valid = Object.keys(SECTOR_BLUEPRINTS).join(", ");
    throw new Error(`Unknown sector "${sector}". Valid sectors: ${valid}`);
  }
  return blueprint;
}

export function filterPermissiveRepos(repos: CandidateRepo[]): CandidateRepo[] {
  return repos.filter((repo) => {
    const spdx =
      typeof repo.license === "string"
        ? repo.license
        : (repo.license?.spdx_id ?? repo.license?.key ?? "");
    return ALLOWED_LICENSES.has(String(spdx).trim().toLowerCase());
  });
}

async function canonicalizePath(targetPath: string): Promise<string> {
  let current = resolve(targetPath);
  const trailingSegments: string[] = [];

  while (true) {
    try {
      const real = await realpath(current);
      return trailingSegments.length > 0 ? join(real, ...trailingSegments.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return resolve(targetPath);
      }
      trailingSegments.push(basename(current));
      current = parent;
    }
  }
}

async function assertConfinedOutDir(
  outDir: string,
  workspaceRoot: string,
): Promise<{ canonicalRoot: string; canonicalTarget: string }> {
  const [canonicalRoot, canonicalTarget] = await Promise.all([
    canonicalizePath(workspaceRoot),
    canonicalizePath(outDir),
  ]);
  const rel = relative(canonicalRoot, canonicalTarget);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new ForgePipelineError(
      "PATH_OUTSIDE_WORKSPACE",
      "plan",
      `Output directory "${outDir}" resolves outside approved workspace root "${canonicalRoot}".`,
    );
  }
  return { canonicalRoot, canonicalTarget };
}

export function verifyConfirmToken(
  token: string | undefined,
  expectedDigest: string,
  nowMs: number = Date.now(),
): { ok: true } | { ok: false; code: ForgeErrorCode; message: string } {
  if (!token || typeof token !== "string" || token.trim().length === 0) {
    return {
      ok: false,
      code: "APPROVAL_REQUIRED",
      message:
        "Execution requires an explicit confirmToken matching the dry-run plan digest. Run with execute: false first and pass the returned confirmToken.",
    };
  }

  const match = /^v1\.([a-f0-9]{64})\.(\d+)$/.exec(token.trim());
  if (!match) {
    return {
      ok: false,
      code: "INVALID_CONFIRM_TOKEN",
      message: "Invalid confirmToken format. Expected v1.<planDigest>.<expiresAtMs>.",
    };
  }

  const [, providedDigest, expiresStr] = match;
  const providedBuf = Buffer.from(providedDigest, "hex");
  const expectedBuf = Buffer.from(expectedDigest, "hex");
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return {
      ok: false,
      code: "CONFIRM_TOKEN_MISMATCH",
      message: "confirmToken does not match the current forge plan digest. Re-run dry-run planning to obtain a fresh token.",
    };
  }

  const expiresAtMs = Number(expiresStr);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    return {
      ok: false,
      code: "CONFIRM_TOKEN_EXPIRED",
      message: "confirmToken has expired. Re-run dry-run planning to obtain a fresh token.",
    };
  }

  if (expiresAtMs - nowMs > MAX_CONFIRM_TOKEN_TTL_MS) {
    return {
      ok: false,
      code: "CONFIRM_TOKEN_EXPIRED",
      message: "confirmToken expiration exceeds maximum allowed TTL.",
    };
  }

  return { ok: true };
}

function buildManualCleanupCommands(completedRemoteForks: string[]): string[] {
  return completedRemoteForks.map((repo) => {
    const repoName = repo.split("/").pop() || repo;
    return `gh repo delete superhypersource/${repoName} --yes`;
  });
}

export async function createForgePlan(input: ForgeInput): Promise<{
  blueprint: SectorBlueprint;
  query: string;
  brandName: string;
  slug: string;
  searchArgs: string[];
  repostitchRoot: string;
  devstackCli: string;
  whiteLabelEnv: Record<string, string>;
  targetOutDir?: string;
  allowOverwrite: boolean;
  plan: ForgePlan;
}> {
  const blueprint = findSectorBlueprint(input.sector);
  const query = (input.query || blueprint.searchQuery).trim();
  const brandName =
    sanitizeEnvValue(input.brand || `${blueprint.id}-studio`).trim() || `${blueprint.id}-studio`;
  const slug =
    brandName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "forged-app";
  const allowOverwrite = Boolean(input.allowOverwrite);
  const workspaceRootInput = input.workspaceRoot ?? input.orgRoot;
  const canonicalWorkspaceRoot = await canonicalizePath(workspaceRootInput);

  let targetOutDir: string | undefined;
  if (input.outDir) {
    const confined = await assertConfinedOutDir(input.outDir, canonicalWorkspaceRoot);
    targetOutDir = confined.canonicalTarget;
  }

  const searchArgs = [
    "search",
    "repos",
    "--license",
    "mit",
    "--license",
    "apache-2.0",
    "--sort",
    "stars",
    "--limit",
    "5",
    "--json",
    "fullName,license,stargazersCount,url",
    "--",
    query,
  ];
  const searchCommand = `gh ${searchArgs.join(" ")}`;
  const forkCommandTemplate = "gh repo fork <owner/repo> --org superhypersource --clone=false";
  const repostitchRoot = resolve(input.orgRoot, "repostitch");
  const devstackCli = resolve(input.orgRoot, "devstack-box", "bin", "devstack.js");
  const whiteLabelEnv = {
    BRAND_NAME: brandName,
    PRIMARY_COLOR: blueprint.primaryColor,
    LOCALE: blueprint.defaultLocale,
    API_BASE_URL: "http://localhost:8000",
  };

  const forceFlag = allowOverwrite ? " --force" : "";
  const devstackCommand = targetOutDir
    ? `node "${devstackCli}" --pack ${blueprint.devstackPack} --brand "${brandName}" --name ${basename(targetOutDir)} --out "${dirname(targetOutDir)}"${forceFlag}`
    : `node "${devstackCli}" --pack ${blueprint.devstackPack} --brand "${brandName}" --name ${slug}`;

  const filesystemTargets = targetOutDir
    ? [
        targetOutDir,
        resolve(targetOutDir, "repostitch.forge.json"),
        resolve(targetOutDir, ".env.example"),
      ]
    : [];

  const canonicalOrgRoot = await canonicalizePath(input.orgRoot);
  const planPayload = JSON.stringify({
    sector: blueprint.id,
    query,
    brandName,
    orgRoot: canonicalOrgRoot,
    workspaceRoot: canonicalWorkspaceRoot,
    targetOutDir: targetOutDir ?? null,
    allowOverwrite,
    searchCommand,
    devstackCommand,
  });
  const planDigest = createHash("sha256").update(planPayload).digest("hex");

  const nowMs = typeof input.nowMs === "number" ? input.nowMs : Date.now();
  const ttlMs =
    typeof input.confirmTokenTtlMs === "number" &&
    Number.isFinite(input.confirmTokenTtlMs) &&
    input.confirmTokenTtlMs > 0 &&
    input.confirmTokenTtlMs <= MAX_CONFIRM_TOKEN_TTL_MS
      ? input.confirmTokenTtlMs
      : DEFAULT_CONFIRM_TOKEN_TTL_MS;
  const expiresAtMs = nowMs + ttlMs;
  const confirmToken = `v1.${planDigest}.${expiresAtMs}`;

  return {
    blueprint,
    query,
    brandName,
    slug,
    searchArgs,
    repostitchRoot,
    devstackCli,
    whiteLabelEnv,
    targetOutDir,
    allowOverwrite,
    plan: {
      planDigest,
      confirmToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
      workspaceRoot: canonicalWorkspaceRoot,
      targetOutDir,
      allowOverwrite,
      plannedCommands: {
        searchCommand,
        forkCommandTemplate,
        devstackCommand,
      },
      filesystemTargets,
    },
  };
}

export async function runForgePipeline(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<ForgePipelineResult> {
  const prepared = await createForgePlan(input);
  const {
    blueprint,
    brandName,
    searchArgs,
    repostitchRoot,
    devstackCli,
    whiteLabelEnv,
    targetOutDir,
    allowOverwrite,
    plan,
  } = prepared;
  const execute = Boolean(input.execute);
  const searchCommand = plan.plannedCommands.searchCommand;
  const devstackCommand = plan.plannedCommands.devstackCommand;

  const forkTargets: ForgeForkTarget[] = [];
  const completedRemoteForks: string[] = [];

  const buildPartialReport = (overrides?: {
    discoverError?: string;
    containerizeError?: string;
    writtenManifest?: string;
    containerExecuted?: boolean;
    rollback?: ForgeRollbackReport;
    verification?: unknown;
  }): ForgePipelineResult => ({
    mode: execute ? "executed" : "dry-run",
    sector: blueprint,
    brandName,
    plan,
    stages: {
      discoverAndFork: {
        searchCommand,
        forkTargets,
        ...(overrides?.discoverError ? { error: overrides.discoverError } : {}),
      },
      stitchAssembly: {
        repostitchRoot,
        preset: blueprint.repostitchPreset,
        whiteLabelEnv,
        writtenManifest: overrides?.writtenManifest,
      },
      containerize: {
        devstackCommand,
        pack: blueprint.devstackPack,
        executed: Boolean(overrides?.containerExecuted),
        outputDir: targetOutDir,
        ...(overrides?.containerizeError ? { error: overrides.containerizeError } : {}),
      },
    },
    ...(overrides?.rollback ? { rollback: overrides.rollback } : {}),
    ...(overrides?.verification !== undefined ? { verification: overrides.verification } : {}),
  });

  if (!execute) {
    forkTargets.push({
      repo: "<discovered-mit-or-apache-repo>",
      forkCommand: plan.plannedCommands.forkCommandTemplate,
      status: "planned (pass --execute and --confirm-token to run gh search + fork)",
    });
    return buildPartialReport();
  }

  const nowMs = typeof input.nowMs === "number" ? input.nowMs : Date.now();
  const tokenCheck = verifyConfirmToken(input.confirmToken, plan.planDigest, nowMs);
  if (!tokenCheck.ok) {
    throw new ForgePipelineError(
      tokenCheck.code,
      "approve",
      tokenCheck.message,
      buildPartialReport(),
    );
  }

  const invokeRunner = (cmd: string, args: string[], cwdOverride?: string) => {
    const cwd = cwdOverride ?? input.orgRoot;
    if (runner === defaultCommandRunner) {
      return runner(cmd, args, {
        cwd,
        timeoutMs: input.commandTimeoutMs,
        maxBuffer: input.commandMaxBuffer,
        signal: input.signal,
      });
    }
    return runner(cmd, args, cwd);
  };

  // Stage 1: Discover permissive repos & fork
  let safeRepos: CandidateRepo[];
  try {
    const searchRes = await invokeRunner("gh", searchArgs);
    const rawList = JSON.parse(searchRes.stdout || "[]") as CandidateRepo[];
    safeRepos = filterPermissiveRepos(rawList).slice(0, 2);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ForgePipelineError(
      "STAGE1_DISCOVERY_FAILED",
      "discoverAndFork",
      message,
      buildPartialReport({
        discoverError: message,
        rollback: {
          rolledBackStaging: false,
          targetOutDirClean: true,
          completedRemoteForks,
          manualCleanupCommands: buildManualCleanupCommands(completedRemoteForks),
        },
      }),
    );
  }

  for (const candidate of safeRepos) {
    const forkArgs = [
      "repo",
      "fork",
      candidate.fullName,
      "--org",
      "superhypersource",
      "--clone=false",
    ];
    const forkCommand = `gh ${forkArgs.join(" ")}`;
    try {
      await invokeRunner("gh", forkArgs);
      completedRemoteForks.push(candidate.fullName);
      forkTargets.push({
        repo: candidate.fullName,
        forkCommand,
        status: "forked-to-superhypersource",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      forkTargets.push({
        repo: candidate.fullName,
        forkCommand,
        status: `failed: ${message}`,
        error: message,
      });
      throw new ForgePipelineError(
        "STAGE1_FORK_FAILED",
        "discoverAndFork",
        message,
        buildPartialReport({
          discoverError: message,
          rollback: {
            rolledBackStaging: false,
            targetOutDirClean: true,
            completedRemoteForks,
            manualCleanupCommands: buildManualCleanupCommands(completedRemoteForks),
          },
        }),
      );
    }
  }

  let writtenManifest: string | undefined;
  let containerExecuted = false;
  let verificationData: unknown;

  if (targetOutDir) {
    const targetExists = await access(targetOutDir).then(
      () => true,
      () => false,
    );
    if (targetExists && !allowOverwrite) {
      const existingEntries = await readdir(targetOutDir).catch(() => []);
      if (existingEntries.length > 0) {
        const message = `Target directory "${targetOutDir}" is not empty. Pass allowOverwrite: true (--allow-overwrite) and a matching confirmToken to overwrite.`;
        throw new ForgePipelineError(
          "TARGET_DIR_NOT_EMPTY",
          "containerize",
          message,
          buildPartialReport({
            containerizeError: message,
            rollback: {
              rolledBackStaging: false,
              targetOutDirClean: true,
              completedRemoteForks,
              manualCleanupCommands: buildManualCleanupCommands(completedRemoteForks),
            },
          }),
        );
      }
    }

    const realOrgRoot = await resolveRealPath(input.orgRoot);
    const realDevstackCli = await resolveRealPath(devstackCli);
    if (!isPathWithinBase(realDevstackCli, realOrgRoot)) {
      const message = `Invalid devstack CLI path: "${realDevstackCli}" resolves outside organization root "${realOrgRoot}".`;
      throw new ForgePipelineError(
        "PATH_OUTSIDE_WORKSPACE",
        "containerize",
        message,
        buildPartialReport({
          containerizeError: message,
          rollback: {
            rolledBackStaging: false,
            targetOutDirClean: true,
            completedRemoteForks,
            manualCleanupCommands: buildManualCleanupCommands(completedRemoteForks),
          },
        }),
      );
    }
    const targetParent = dirname(targetOutDir);
    const targetName = basename(targetOutDir);
    await mkdir(targetParent, { recursive: true });
    const stagingParent = await mkdtemp(resolve(targetParent, ".super-forge-stage-"));
    const stagingDir = resolve(stagingParent, targetName);
    const backupDir = resolve(stagingParent, ".backup");
    let movedExistingToBackup = false;

    try {
      await mkdir(stagingDir, { recursive: true });
      const stagedManifestPath = resolve(stagingDir, "repostitch.forge.json");
      await writeFile(
        stagedManifestPath,
        JSON.stringify(
          {
            productName: brandName,
            sector: blueprint.id,
            repostitchPreset: blueprint.repostitchPreset,
            recommendedModules: blueprint.recommendedModules,
            whiteLabelEnv,
            forkedRepos: forkTargets.map((f) => f.repo),
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );

      // Seed .env.example inside staging before running devstack-box --pack
      await writeFile(
        resolve(stagingDir, ".env.example"),
        Object.entries(whiteLabelEnv)
          .map(([k, v]) => `${k}=${sanitizeEnvValue(v)}`)
          .join("\n") + "\n",
        "utf8",
      );

      const devstackArgs = [
        realDevstackCli,
        "--pack",
        blueprint.devstackPack,
        "--brand",
        brandName,
        "--name",
        targetName,
        "--out",
        stagingParent,
        ...(allowOverwrite ? ["--force"] : []),
      ];
      await invokeRunner("node", devstackArgs, realOrgRoot);

      if (input.verifyStaged) {
        const stagedVerify = await input.verifyStaged(stagingDir);
        verificationData = stagedVerify.data;
        if (!stagedVerify.ok) {
          const message =
            stagedVerify.summary ||
            "Post-execution verification failed on staged output; rolled back before promoting to targetOutDir.";
          throw new ForgePipelineError(
            "POST_EXECUTION_VERIFICATION_FAILED",
            "verify",
            message,
            buildPartialReport({
              containerizeError: message,
              verification: stagedVerify.data,
              rollback: {
                rolledBackStaging: true,
                targetOutDirClean: true,
                completedRemoteForks,
                manualCleanupCommands: buildManualCleanupCommands(completedRemoteForks),
              },
            }),
          );
        }
      }

      if (targetExists) {
        await rename(targetOutDir, backupDir);
        movedExistingToBackup = true;
      }
      await rename(stagingDir, targetOutDir);
      writtenManifest = resolve(targetOutDir, "repostitch.forge.json");
      containerExecuted = true;
    } catch (err) {
      if (movedExistingToBackup) {
        await rename(backupDir, targetOutDir).catch(() => {});
      }
      if (err instanceof ForgePipelineError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new ForgePipelineError(
        "STAGE3_CONTAINERIZE_FAILED",
        "containerize",
        message,
        buildPartialReport({
          containerizeError: message,
          rollback: {
            rolledBackStaging: true,
            targetOutDirClean: true,
            completedRemoteForks,
            manualCleanupCommands: buildManualCleanupCommands(completedRemoteForks),
          },
        }),
      );
    } finally {
      await rm(stagingParent, { recursive: true, force: true });
    }
  }

  return buildPartialReport({
    writtenManifest,
    containerExecuted,
    verification: verificationData,
  });
}
