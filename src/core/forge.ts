import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { isPathWithinBase, resolveRealPath } from "./paths.ts";

function sanitizeEnvValue(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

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
  outDir?: string;
  orgRoot: string;
  execute?: boolean;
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

export function findSectorBlueprint(sector?: string): SectorBlueprint {
  const key = (sector || "retail").trim().toLowerCase();
  const blueprint = SECTOR_BLUEPRINTS[key];
  if (!blueprint) {
    const valid = Object.keys(SECTOR_BLUEPRINTS).join(", ");
    throw new Error(`Unknown sector "${sector}". Valid sectors: ${valid}`);
  }
  return blueprint;
}

export const REPO_SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CONTROL_CHARS_PATTERN = /[\x00-\x1f\x7f]/;

export function validateSearchQuery(rawQuery: string): string {
  if (CONTROL_CHARS_PATTERN.test(rawQuery)) {
    throw new Error("Invalid forge search query: control characters are not allowed.");
  }
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0) {
    throw new Error("Invalid forge search query: query must not be empty.");
  }
  if (trimmed.startsWith("-")) {
    throw new Error('Invalid forge search query: query must not start with "-".');
  }
  return trimmed;
}

export function isValidRepoSlug(fullName: unknown): fullName is string {
  if (typeof fullName !== "string") return false;
  if (fullName.startsWith("-")) return false;
  if (!REPO_SLUG_PATTERN.test(fullName)) return false;
  const [owner, repo] = fullName.split("/");
  return owner !== "." && owner !== ".." && repo !== "." && repo !== "..";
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
  const query = validateSearchQuery(input.query !== undefined ? input.query : blueprint.searchQuery);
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
    const safeRepos = filterPermissiveRepos(rawList)
      .filter((repo) => isValidRepoSlug(repo.fullName))
      .slice(0, 2);
    for (const candidate of safeRepos) {
      const forkArgs = ["repo", "fork", "--org", "superhypersource", "--clone=false", "--", candidate.fullName];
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
      forkCommand: "gh repo fork --org superhypersource --clone=false -- <owner/repo>",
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
