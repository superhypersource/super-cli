import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { isPathWithinBase, resolveRealPath } from "./paths.ts";
import type {
  CommandRunnerOptions,
  CommandRunnerResult,
  ExecutionBudget,
  TerminationReason,
} from "../types.ts";

function sanitizeEnvValue(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

const execFileAsync = promisify(execFile);

export const ALLOWED_LICENSES = new Set(["mit", "apache-2.0", "bsd-3-clause"]);
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
export const DEFAULT_COMMAND_MAX_BUFFER = 10 * 1024 * 1024;
export const FORGE_CHECKPOINT_FILE = "forge.checkpoint.json";

export type ForgeStageName = "discoverAndFork" | "stitchAssembly" | "containerize";

export interface ForgeCheckpointManifest {
  version: 1;
  sector: string;
  brandName: string;
  completedStages: ForgeStageName[];
  terminationReason: TerminationReason;
  updatedAt: string;
  discoverAndFork?: {
    searchCommand: string;
    forkTargets: Array<{ repo: string; forkCommand: string; status: string }>;
  };
  error?: string;
}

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

export interface ForgeInput {
  sector?: string;
  query?: string;
  brand?: string;
  outDir?: string;
  orgRoot: string;
  execute?: boolean;
  resume?: boolean;
  budget?: Pick<ExecutionBudget, "timeoutMs" | "maxBuffer" | "signal">;
}

export interface CommandRunner {
  (
    cmd: string,
    args: string[],
    cwd?: string,
    options?: CommandRunnerOptions,
  ): Promise<CommandRunnerResult>;
}

function classifyCommandError(
  err: unknown,
  signal?: AbortSignal,
): { terminationReason: TerminationReason; stdout: string; stderr: string; error: string } {
  const rec = (typeof err === "object" && err !== null ? err : {}) as Record<string, unknown>;
  const stdout = String(rec.stdout ?? "");
  const stderr = String(rec.stderr ?? "");
  const error = err instanceof Error ? err.message : String(err);
  const code = typeof rec.code === "string" ? rec.code : "";
  const name = err instanceof Error ? err.name : "";
  const killed = Boolean(rec.killed);

  if (signal?.aborted || name === "AbortError" || code === "ABORT_ERR") {
    const reason = signal?.reason;
    const isTimeout = reason instanceof Error && reason.name === "TimeoutError";
    return {
      terminationReason: isTimeout ? "timed_out" : "aborted",
      stdout,
      stderr,
      error,
    };
  }
  if (killed || code === "ETIMEDOUT") {
    return { terminationReason: "timed_out", stdout, stderr, error };
  }
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return { terminationReason: "budget_exceeded", stdout, stderr, error };
  }
  return { terminationReason: "failed", stdout, stderr, error };
}

export async function defaultCommandRunner(
  cmd: string,
  args: string[],
  cwd?: string,
  options?: CommandRunnerOptions,
): Promise<CommandRunnerResult> {
  const timeout =
    typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_COMMAND_TIMEOUT_MS;
  const maxBuffer =
    typeof options?.maxBuffer === "number" && Number.isFinite(options.maxBuffer) && options.maxBuffer > 0
      ? options.maxBuffer
      : DEFAULT_COMMAND_MAX_BUFFER;
  const signal = options?.signal;

  if (signal?.aborted) {
    const reason = signal.reason;
    const isTimeout = reason instanceof Error && reason.name === "TimeoutError";
    return {
      stdout: "",
      stderr: "",
      terminationReason: isTimeout ? "timed_out" : "aborted",
      error: reason instanceof Error ? reason.message : "Command aborted before execution",
    };
  }

  try {
    const res = await execFileAsync(cmd, args, {
      cwd,
      timeout,
      maxBuffer,
      signal,
    });
    return {
      stdout: String(res.stdout ?? ""),
      stderr: String(res.stderr ?? ""),
      terminationReason: "completed",
    };
  } catch (err) {
    return classifyCommandError(err, signal);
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

async function readCheckpoint(targetOutDir: string): Promise<ForgeCheckpointManifest | null> {
  const checkpointPath = resolve(targetOutDir, FORGE_CHECKPOINT_FILE);
  try {
    const raw = await readFile(checkpointPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<ForgeCheckpointManifest>;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.completedStages)) {
      return parsed as ForgeCheckpointManifest;
    }
    return null;
  } catch {
    return null;
  }
}

async function writeCheckpoint(targetDir: string, manifest: ForgeCheckpointManifest): Promise<string> {
  await mkdir(targetDir, { recursive: true });
  const checkpointPath = resolve(targetDir, FORGE_CHECKPOINT_FILE);
  await writeFile(checkpointPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return checkpointPath;
}

function isBoundedTermination(reason?: TerminationReason): reason is "timed_out" | "aborted" | "budget_exceeded" {
  return reason === "timed_out" || reason === "aborted" || reason === "budget_exceeded";
}

export async function runForgePipeline(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<{
  mode: "dry-run" | "executed";
  sector: SectorBlueprint;
  brandName: string;
  terminationReason: TerminationReason;
  checkpointPath?: string;
  resumedFromStage?: ForgeStageName;
  error?: string;
  stages: {
    discoverAndFork: {
      searchCommand: string;
      forkTargets: Array<{ repo: string; forkCommand: string; status: string }>;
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
    };
  };
}> {
  const blueprint = findSectorBlueprint(input.sector);
  const query = (input.query || blueprint.searchQuery).trim();
  const brandName = sanitizeEnvValue(input.brand || `${blueprint.id}-studio`).trim() || `${blueprint.id}-studio`;
  const slug = brandName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "forged-app";
  const execute = Boolean(input.execute);
  const targetOutDir = input.outDir ? resolve(input.outDir) : undefined;
  const runnerOpts: CommandRunnerOptions = {
    timeoutMs: input.budget?.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
    maxBuffer: input.budget?.maxBuffer ?? DEFAULT_COMMAND_MAX_BUFFER,
    signal: input.budget?.signal,
  };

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

  const repostitchRoot = resolve(input.orgRoot, "repostitch");
  const devstackCli = resolve(input.orgRoot, "devstack-box", "bin", "devstack.js");
  const whiteLabelEnv = {
    BRAND_NAME: brandName,
    PRIMARY_COLOR: blueprint.primaryColor,
    LOCALE: blueprint.defaultLocale,
    API_BASE_URL: "http://localhost:8000",
  };
  const devstackCommand = targetOutDir
    ? `node "${devstackCli}" --pack ${blueprint.devstackPack} --brand "${brandName}" --name ${basename(targetOutDir)} --out "${dirname(targetOutDir)}" --force`
    : `node "${devstackCli}" --pack ${blueprint.devstackPack} --brand "${brandName}" --name ${slug}`;

  const forkTargets: Array<{ repo: string; forkCommand: string; status: string }> = [];
  const completedStages: ForgeStageName[] = [];
  let checkpointPath: string | undefined;
  let resumedFromStage: ForgeStageName | undefined;

  const existingCheckpoint =
    execute && targetOutDir && input.resume ? await readCheckpoint(targetOutDir) : null;
  const canResumeDiscover = Boolean(
    existingCheckpoint &&
      existingCheckpoint.sector === blueprint.id &&
      existingCheckpoint.brandName === brandName &&
      existingCheckpoint.completedStages.includes("discoverAndFork") &&
      existingCheckpoint.discoverAndFork,
  );

  const buildResult = (
    terminationReason: TerminationReason,
    writtenManifest?: string,
    containerExecuted = false,
    error?: string,
  ) => ({
    mode: (execute ? "executed" : "dry-run") as "dry-run" | "executed",
    sector: blueprint,
    brandName,
    terminationReason,
    ...(checkpointPath ? { checkpointPath } : {}),
    ...(resumedFromStage ? { resumedFromStage } : {}),
    ...(error ? { error } : {}),
    stages: {
      discoverAndFork: {
        searchCommand,
        forkTargets,
      },
      stitchAssembly: {
        repostitchRoot,
        preset: blueprint.repostitchPreset,
        whiteLabelEnv,
        writtenManifest,
      },
      containerize: {
        devstackCommand,
        pack: blueprint.devstackPack,
        executed: containerExecuted,
        outputDir: targetOutDir,
      },
    },
  });

  if (execute) {
    if (canResumeDiscover && existingCheckpoint?.discoverAndFork) {
      forkTargets.push(...existingCheckpoint.discoverAndFork.forkTargets);
      completedStages.push("discoverAndFork");
      resumedFromStage = "stitchAssembly";
    } else {
      const searchRes = await runner("gh", searchArgs, input.orgRoot, runnerOpts);
      if (isBoundedTermination(searchRes.terminationReason)) {
        if (targetOutDir) {
          checkpointPath = await writeCheckpoint(targetOutDir, {
            version: 1,
            sector: blueprint.id,
            brandName,
            completedStages,
            terminationReason: searchRes.terminationReason,
            updatedAt: new Date().toISOString(),
            discoverAndFork: { searchCommand, forkTargets },
            error: searchRes.error,
          });
        }
        return buildResult(searchRes.terminationReason, undefined, false, searchRes.error);
      }
      if (searchRes.terminationReason === "failed") {
        throw new Error(searchRes.error || "gh search repos failed");
      }

      const rawList = JSON.parse(searchRes.stdout || "[]") as CandidateRepo[];
      const safeRepos = filterPermissiveRepos(rawList).slice(0, 2);
      for (const candidate of safeRepos) {
        const forkArgs = ["repo", "fork", candidate.fullName, "--org", "superhypersource", "--clone=false"];
        const forkRes = await runner("gh", forkArgs, input.orgRoot, runnerOpts);
        if (isBoundedTermination(forkRes.terminationReason)) {
          if (targetOutDir) {
            checkpointPath = await writeCheckpoint(targetOutDir, {
              version: 1,
              sector: blueprint.id,
              brandName,
              completedStages,
              terminationReason: forkRes.terminationReason,
              updatedAt: new Date().toISOString(),
              discoverAndFork: { searchCommand, forkTargets },
              error: forkRes.error,
            });
          }
          return buildResult(forkRes.terminationReason, undefined, false, forkRes.error);
        }
        if (forkRes.terminationReason === "failed") {
          throw new Error(forkRes.error || `gh repo fork failed for ${candidate.fullName}`);
        }
        forkTargets.push({
          repo: candidate.fullName,
          forkCommand: `gh ${forkArgs.join(" ")}`,
          status: "forked-to-superhypersource",
        });
      }
      completedStages.push("discoverAndFork");
    }
  } else {
    forkTargets.push({
      repo: "<discovered-mit-or-apache-repo>",
      forkCommand: "gh repo fork <owner/repo> --org superhypersource --clone=false",
      status: "planned (pass --execute to run gh search + fork)",
    });
  }

  let writtenManifest: string | undefined;
  let containerExecuted = false;

  if (execute && targetOutDir) {
    if (
      canResumeDiscover &&
      existingCheckpoint?.completedStages.includes("stitchAssembly") &&
      existingCheckpoint?.completedStages.includes("containerize")
    ) {
      checkpointPath = resolve(targetOutDir, FORGE_CHECKPOINT_FILE);
      resumedFromStage = "containerize";
      return buildResult("completed", resolve(targetOutDir, "repostitch.forge.json"), true);
    }

    const realOrgRoot = await resolveRealPath(input.orgRoot);
    const realDevstackCli = await resolveRealPath(devstackCli);
    if (!isPathWithinBase(realDevstackCli, realOrgRoot)) {
      throw new Error(
        `Invalid devstack CLI path: "${realDevstackCli}" resolves outside organization root "${realOrgRoot}".`,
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
        "--force",
      ];
      const devstackRes = await runner("node", devstackArgs, realOrgRoot, runnerOpts);
      if (isBoundedTermination(devstackRes.terminationReason)) {
        checkpointPath = await writeCheckpoint(targetOutDir, {
          version: 1,
          sector: blueprint.id,
          brandName,
          completedStages,
          terminationReason: devstackRes.terminationReason,
          updatedAt: new Date().toISOString(),
          discoverAndFork: { searchCommand, forkTargets },
          error: devstackRes.error,
        });
        return buildResult(devstackRes.terminationReason, undefined, false, devstackRes.error);
      }
      if (devstackRes.terminationReason === "failed") {
        throw new Error(devstackRes.error || "devstack-box execution failed");
      }

      completedStages.push("stitchAssembly", "containerize");
      await writeCheckpoint(stagingDir, {
        version: 1,
        sector: blueprint.id,
        brandName,
        completedStages,
        terminationReason: "completed",
        updatedAt: new Date().toISOString(),
        discoverAndFork: { searchCommand, forkTargets },
      });

      const targetExists = await access(targetOutDir).then(
        () => true,
        () => false,
      );
      if (targetExists) {
        await rename(targetOutDir, backupDir);
        movedExistingToBackup = true;
      }
      await rename(stagingDir, targetOutDir);
      writtenManifest = resolve(targetOutDir, "repostitch.forge.json");
      checkpointPath = resolve(targetOutDir, FORGE_CHECKPOINT_FILE);
      containerExecuted = true;
    } catch (err) {
      if (movedExistingToBackup) {
        await rename(backupDir, targetOutDir).catch(() => {});
      }
      throw err;
    } finally {
      await rm(stagingParent, { recursive: true, force: true });
    }
  }

  return buildResult("completed", writtenManifest, containerExecuted);
}
