import { execFile } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { isPathWithinBase, resolveRealPath } from "./paths.ts";

export const FORGE_CONFIRMATION_TTL_MS = 5 * 60 * 1000;

interface ForgeConfirmationRecord {
  planHash: Buffer;
  expiresAt: number;
}

const forgeConfirmationTokens = new Map<string, ForgeConfirmationRecord>();

function pruneExpiredConfirmationTokens(now: number): void {
  for (const [token, record] of forgeConfirmationTokens.entries()) {
    if (record.expiresAt <= now) {
      forgeConfirmationTokens.delete(token);
    }
  }
}

function computeForgePlanHash(plan: {
  sector: string;
  query: string;
  brand: string;
  outDir: string;
  orgRoot: string;
}): Buffer {
  return createHash("sha256")
    .update(
      JSON.stringify([plan.sector, plan.query, plan.brand, plan.outDir, plan.orgRoot]),
      "utf8",
    )
    .digest();
}

function issueForgeConfirmationToken(
  planHash: Buffer,
  ttlMs = FORGE_CONFIRMATION_TTL_MS,
): { token: string; expiresAt: string } {
  const now = Date.now();
  pruneExpiredConfirmationTokens(now);
  const token = randomBytes(24).toString("hex");
  const expiresAt = now + ttlMs;
  forgeConfirmationTokens.set(token, { planHash, expiresAt });
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

function consumeForgeConfirmationToken(
  rawToken: string | undefined,
  expectedPlanHash: Buffer,
): void {
  const now = Date.now();
  pruneExpiredConfirmationTokens(now);

  if (typeof rawToken !== "string" || rawToken.trim().length === 0) {
    throw new Error(
      "Missing confirmation token: run super_forge in dry-run mode first and pass the returned confirmationToken for the exact same parameters.",
    );
  }

  const token = rawToken.trim();
  const record = forgeConfirmationTokens.get(token);
  if (!record) {
    throw new Error(
      "Invalid or already-used confirmation token: run super_forge in dry-run mode to generate a fresh single-use confirmationToken.",
    );
  }

  if (record.expiresAt <= now) {
    forgeConfirmationTokens.delete(token);
    throw new Error(
      "Confirmation token has expired: run super_forge in dry-run mode to generate a fresh confirmationToken.",
    );
  }

  if (
    record.planHash.length !== expectedPlanHash.length ||
    !timingSafeEqual(record.planHash, expectedPlanHash)
  ) {
    throw new Error(
      "Confirmation token does not match the requested forge plan parameters: run dry-run again for these exact parameters.",
    );
  }

  // Strictly single-use: consume token immediately before any mutation runs.
  forgeConfirmationTokens.delete(token);
}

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
  confirmationToken?: string;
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
  confirmationToken?: string;
  confirmationExpiresAt?: string;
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

  const realOrgRoot = await resolveRealPath(input.orgRoot);
  const canonicalOutDir = targetOutDir ? await resolveRealPath(targetOutDir) : "";
  const planHash = computeForgePlanHash({
    sector: blueprint.id,
    query,
    brand: brandName,
    outDir: canonicalOutDir,
    orgRoot: realOrgRoot,
  });

  let confirmationToken: string | undefined;
  let confirmationExpiresAt: string | undefined;

  if (execute) {
    consumeForgeConfirmationToken(input.confirmationToken, planHash);
  } else {
    const issued = issueForgeConfirmationToken(planHash);
    confirmationToken = issued.token;
    confirmationExpiresAt = issued.expiresAt;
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

  if (execute && targetOutDir) {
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
    ...(confirmationToken ? { confirmationToken, confirmationExpiresAt } : {}),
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
