import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { isPathWithinBase, resolveRealPath } from "./paths.ts";

function sanitizeEnvValue(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;
const DEFAULT_KILL_GRACE_MS = 2_000;
const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024;

export const ALLOWED_LICENSES = new Set(["mit", "apache-2.0", "bsd-3-clause"]);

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
}

export interface CommandRunner {
  (cmd: string, args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }>;
}

export interface BoundedCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  killGraceMs?: number;
  maxBuffer?: number;
}

function resolveCommandTimeoutMs(explicitMs?: number): number {
  if (typeof explicitMs === "number" && Number.isFinite(explicitMs) && explicitMs > 0) {
    return Math.floor(explicitMs);
  }
  const envVal = process.env.SUPER_CLI_COMMAND_TIMEOUT_MS;
  if (envVal) {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_COMMAND_TIMEOUT_MS;
}

export function runBoundedCommand(
  cmd: string,
  args: string[],
  options: BoundedCommandOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const timeoutMs = resolveCommandTimeoutMs(options.timeoutMs);
  const killGraceMs =
    typeof options.killGraceMs === "number" && Number.isFinite(options.killGraceMs) && options.killGraceMs > 0
      ? Math.floor(options.killGraceMs)
      : DEFAULT_KILL_GRACE_MS;
  const maxBuffer =
    typeof options.maxBuffer === "number" && Number.isFinite(options.maxBuffer) && options.maxBuffer > 0
      ? Math.floor(options.maxBuffer)
      : DEFAULT_MAX_BUFFER;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...(options.env ?? {}),
  };

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let bufferExceeded = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const clearTimers = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    const escalateKill = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore if already exited
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore if already exited
          }
        }, killGraceMs);
        killTimer.unref?.();
      }
    };

    const getOutput = () => ({
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: Buffer.concat(stderrChunks).toString("utf8"),
    });

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      rejectPromise(err);
    };

    const finishResolve = (val: { stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      resolvePromise(val);
    };

    let timeoutTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timedOut = true;
      escalateKill();
    }, timeoutMs);
    timeoutTimer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) {
        bufferExceeded = true;
        escalateKill();
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maxBuffer) {
        bufferExceeded = true;
        escalateKill();
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on("error", (err: NodeJS.ErrnoException & { stdout?: string; stderr?: string }) => {
      clearTimers();
      const { stdout, stderr } = getOutput();
      err.stdout = stdout;
      err.stderr = stderr;
      finishReject(err);
    });

    child.on("close", (code, signal) => {
      clearTimers();
      const { stdout, stderr } = getOutput();

      if (timedOut) {
        const err = new Error(
          `Command timed out after ${timeoutMs}ms: ${cmd} ${args.join(" ")}`,
        ) as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stdout?: string; stderr?: string };
        err.code = "ETIMEDOUT";
        err.killed = true;
        err.signal = signal ?? "SIGTERM";
        err.stdout = stdout;
        err.stderr = stderr;
        finishReject(err);
        return;
      }

      if (bufferExceeded) {
        const err = new Error(
          `Command output exceeded ${maxBuffer} bytes: ${cmd} ${args.join(" ")}`,
        ) as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stdout?: string; stderr?: string };
        err.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        err.killed = true;
        err.signal = signal ?? "SIGTERM";
        err.stdout = stdout;
        err.stderr = stderr;
        finishReject(err);
        return;
      }

      if (code !== 0) {
        const detail = stderr.trim() || stdout.trim();
        const err = new Error(
          `Command failed (${signal ? `signal ${signal}` : `exit code ${code}`}): ${cmd} ${args.join(" ")}${detail ? `: ${detail}` : ""}`,
        ) as NodeJS.ErrnoException & { signal?: string | null; stdout?: string; stderr?: string };
        err.code = code !== null ? String(code) : (signal ?? "ERR_COMMAND_FAILED");
        err.signal = signal;
        err.stdout = stdout;
        err.stderr = stderr;
        finishReject(err);
        return;
      }

      finishResolve({ stdout, stderr });
    });
  });
}

export async function defaultCommandRunner(
  cmd: string,
  args: string[],
  cwd?: string,
  options?: Omit<BoundedCommandOptions, "cwd">,
): Promise<{ stdout: string; stderr: string }> {
  return runBoundedCommand(cmd, args, { ...options, cwd });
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

export async function runForgePipeline(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<{
  mode: "dry-run" | "executed";
  sector: SectorBlueprint;
  brandName: string;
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

  const forkTargets: Array<{ repo: string; forkCommand: string; status: string }> = [];

  if (execute) {
    const searchRes = await runner("gh", searchArgs, input.orgRoot);
    const rawList = JSON.parse(searchRes.stdout || "[]") as CandidateRepo[];
    const safeRepos = filterPermissiveRepos(rawList).slice(0, 2);
    for (const candidate of safeRepos) {
      const forkArgs = ["repo", "fork", candidate.fullName, "--org", "superhypersource", "--clone=false"];
      await runner("gh", forkArgs, input.orgRoot);
      forkTargets.push({
        repo: candidate.fullName,
        forkCommand: `gh ${forkArgs.join(" ")}`,
        status: "forked-to-superhypersource",
      });
    }
  } else {
    forkTargets.push({
      repo: "<discovered-mit-or-apache-repo>",
      forkCommand: "gh repo fork <owner/repo> --org superhypersource --clone=false",
      status: "planned (pass --execute to run gh search + fork)",
    });
  }

  const repostitchRoot = resolve(input.orgRoot, "repostitch");
  const devstackCli = resolve(input.orgRoot, "devstack-box", "bin", "devstack.js");
  const whiteLabelEnv = {
    BRAND_NAME: brandName,
    PRIMARY_COLOR: blueprint.primaryColor,
    LOCALE: blueprint.defaultLocale,
    API_BASE_URL: "http://localhost:8000",
  };

  let writtenManifest: string | undefined;
  let containerExecuted = false;
  const targetOutDir = input.outDir ? resolve(input.outDir) : undefined;

  if (execute && targetOutDir) {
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
      await runner("node", devstackArgs, realOrgRoot);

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

  const devstackCommand = targetOutDir
    ? `node "${devstackCli}" --pack ${blueprint.devstackPack} --brand "${brandName}" --name ${basename(targetOutDir)} --out "${dirname(targetOutDir)}" --force`
    : `node "${devstackCli}" --pack ${blueprint.devstackPack} --brand "${brandName}" --name ${slug}`;

  return {
    mode: execute ? "executed" : "dry-run",
    sector: blueprint,
    brandName,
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
  };
}
