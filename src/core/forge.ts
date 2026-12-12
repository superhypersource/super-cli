import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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
  org?: string;
  outDir?: string;
  orgRoot: string;
  execute?: boolean;
}

export interface ForgeStageError {
  code: string;
  message: string;
  command?: string;
}

export interface CommandRunner {
  (cmd: string, args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }>;
}

async function defaultCommandRunner(
  cmd: string,
  args: string[],
  cwd?: string,
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync(cmd, args, { cwd });
  return { stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") };
}

function formatShellArg(arg: string): string {
  if (/[\s"'\\]/.test(arg)) {
    return `"${arg.replace(/["\\]/g, "\\$&")}"`;
  }
  return arg;
}

function formatCommand(cmd: string, args: string[]): string {
  return [cmd, ...args.map(formatShellArg)].join(" ");
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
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

export async function runForgePipeline(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<{
  ok: boolean;
  mode: "dry-run" | "executed";
  org?: string;
  sector: SectorBlueprint;
  brandName: string;
  stages: {
    discoverAndFork: {
      searchCommand: string;
      org?: string;
      forkTargets: Array<{ repo: string; forkCommand: string; status: string }>;
    };
    stitchAssembly: {
      repostitchRoot: string;
      repostitchCli: string;
      command: string;
      preset: string;
      whiteLabelEnv: Record<string, string>;
      executed: boolean;
      error?: ForgeStageError;
    };
    containerize: {
      devstackCommand: string;
      pack: string;
      executed: boolean;
      outputDir?: string;
      error?: ForgeStageError;
    };
  };
}> {
  const blueprint = findSectorBlueprint(input.sector);
  const query = (input.query || blueprint.searchQuery).trim();
  const brandName = (input.brand || `${blueprint.id}-studio`).trim();
  const targetOrg = input.org?.trim() || undefined;
  const slug = brandName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "forged-app";
  const execute = Boolean(input.execute);

  const searchArgs = [
    "search",
    "repos",
    query,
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
  ];
  const searchCommand = formatCommand("gh", searchArgs);

  const forkTargets: Array<{ repo: string; forkCommand: string; status: string }> = [];
  const discoveredRepos: string[] = [];

  if (execute) {
    try {
      const searchRes = await runner("gh", searchArgs, input.orgRoot);
      const rawList = JSON.parse(searchRes.stdout || "[]") as CandidateRepo[];
      const safeRepos = filterPermissiveRepos(rawList).slice(0, 2);
      for (const candidate of safeRepos) {
        discoveredRepos.push(candidate.fullName);
        const forkArgs = targetOrg
          ? ["repo", "fork", candidate.fullName, "--org", targetOrg, "--clone=false"]
          : ["repo", "fork", candidate.fullName, "--clone=false"];
        await runner("gh", forkArgs, input.orgRoot);
        forkTargets.push({
          repo: candidate.fullName,
          forkCommand: formatCommand("gh", forkArgs),
          status: targetOrg ? `forked-to-${targetOrg}` : "forked",
        });
      }
    } catch (err) {
      forkTargets.push({
        repo: "github-discovery",
        forkCommand: searchCommand,
        status: `skipped: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  } else {
    const plannedForkArgs = targetOrg
      ? ["repo", "fork", "<owner/repo>", "--org", targetOrg, "--clone=false"]
      : ["repo", "fork", "<owner/repo>", "--clone=false"];
    forkTargets.push({
      repo: "<discovered-mit-or-apache-repo>",
      forkCommand: formatCommand("gh", plannedForkArgs),
      status: "planned (pass --execute to run gh search + fork)",
    });
  }

  const repostitchRoot = resolve(input.orgRoot, "repostitch");
  const repostitchCli = resolve(repostitchRoot, "bin", "repostitch.mjs");
  const devstackCli = resolve(input.orgRoot, "devstack-box", "bin", "devstack.js");
  const whiteLabelEnv = {
    BRAND_NAME: brandName,
    PRIMARY_COLOR: blueprint.primaryColor,
    LOCALE: blueprint.defaultLocale,
    API_BASE_URL: "http://localhost:8000",
  };

  const targetOutDir = input.outDir ? resolve(input.outDir) : undefined;

  const repostitchArgs = [
    repostitchCli,
    "stitch",
    ...discoveredRepos.flatMap((repo) => ["--repo", repo]),
    "--preset",
    blueprint.repostitchPreset,
    "--name",
    brandName,
    ...(targetOutDir ? ["--out", targetOutDir] : []),
    "--json",
  ];
  const stitchCommand = formatCommand("node", repostitchArgs);

  const devstackArgs = targetOutDir
    ? [
        devstackCli,
        "--pack",
        blueprint.devstackPack,
        "--brand",
        brandName,
        "--name",
        basename(targetOutDir),
        "--out",
        dirname(targetOutDir),
        "--force",
      ]
    : [
        devstackCli,
        "--pack",
        blueprint.devstackPack,
        "--brand",
        brandName,
        "--name",
        slug,
      ];
  const devstackCommand = formatCommand("node", devstackArgs);

  let stitchExecuted = false;
  let stitchError: ForgeStageError | undefined;
  let containerExecuted = false;
  let containerError: ForgeStageError | undefined;

  if (execute && targetOutDir) {
    if (!(await pathExists(repostitchCli))) {
      stitchError = {
        code: "REPOSTITCH_NOT_FOUND",
        message: `repostitch CLI not found at ${repostitchCli}`,
        command: stitchCommand,
      };
    } else {
      try {
        await runner("node", repostitchArgs, input.orgRoot);
        stitchExecuted = true;
      } catch (err) {
        stitchError = {
          code: "REPOSTITCH_EXECUTION_FAILED",
          message: err instanceof Error ? err.message : String(err),
          command: stitchCommand,
        };
      }
    }

    if (!stitchError) {
      try {
        await runner("node", devstackArgs, input.orgRoot);
        containerExecuted = true;
      } catch (err) {
        containerError = {
          code: "DEVSTACK_EXECUTION_FAILED",
          message: err instanceof Error ? err.message : String(err),
          command: devstackCommand,
        };
      }
    }
  }

  return {
    ok: !stitchError && !containerError,
    mode: execute ? "executed" : "dry-run",
    ...(targetOrg ? { org: targetOrg } : {}),
    sector: blueprint,
    brandName,
    stages: {
      discoverAndFork: {
        searchCommand,
        ...(targetOrg ? { org: targetOrg } : {}),
        forkTargets,
      },
      stitchAssembly: {
        repostitchRoot,
        repostitchCli,
        command: stitchCommand,
        preset: blueprint.repostitchPreset,
        whiteLabelEnv,
        executed: stitchExecuted,
        ...(stitchError ? { error: stitchError } : {}),
      },
      containerize: {
        devstackCommand,
        pack: blueprint.devstackPack,
        executed: containerExecuted,
        outputDir: targetOutDir,
        ...(containerError ? { error: containerError } : {}),
      },
    },
  };
}
