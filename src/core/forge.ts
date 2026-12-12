import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { normalizeAllowlist } from "./approval.ts";
import { assertPathWithinBase, isPathWithinBase, resolveRealPath } from "./paths.ts";
import type {
  DoctorReport,
  LoopEvaluationMetric,
  MeshReport,
  SecretScanReport,
} from "../types.ts";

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
  workspaceRoot?: string;
  allowlist?: string[];
  execute?: boolean;
}

export interface DiscoverLoopReport {
  loop: "discover";
  ok: boolean;
  mode: "dry-run" | "executed";
  sector: SectorBlueprint;
  query: string;
  allowlist: string[];
  searchCommand: string;
  forkTargets: Array<{ repo: string; forkCommand: string; status: string }>;
  metric: LoopEvaluationMetric;
}

export interface AssembleLoopReport {
  loop: "assemble";
  ok: boolean;
  mode: "dry-run" | "executed";
  sector: SectorBlueprint;
  brandName: string;
  repostitchRoot: string;
  repostitchCliPath: string;
  repostitchAvailable: boolean;
  invocationMode: "cli" | "planned" | "unavailable";
  preset: string;
  whiteLabelEnv: Record<string, string>;
  executed: boolean;
  outputDir?: string;
  reason?: string;
  metric: LoopEvaluationMetric;
}

export interface ContainerizeLoopReport {
  loop: "containerize";
  ok: boolean;
  mode: "dry-run" | "executed";
  sector: SectorBlueprint;
  brandName: string;
  devstackCommand: string;
  pack: string;
  executed: boolean;
  outputDir?: string;
  metric: LoopEvaluationMetric;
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

export function resolveSanitizedBrand(blueprint: SectorBlueprint, rawBrand?: string): string {
  return sanitizeEnvValue(rawBrand || `${blueprint.id}-studio`).trim() || `${blueprint.id}-studio`;
}

export function buildWhiteLabelEnv(blueprint: SectorBlueprint, brandName: string): Record<string, string> {
  return {
    BRAND_NAME: brandName,
    PRIMARY_COLOR: blueprint.primaryColor,
    LOCALE: blueprint.defaultLocale,
    API_BASE_URL: "http://localhost:8000",
  };
}

/**
 * Enforces canonical symlink-aware path containment on outDir inside workspaceRoot
 * BEFORE any parent directory or temporary staging folder can be created.
 */
export async function resolveContainedOutDir(
  outDir: string | undefined,
  workspaceRoot: string,
): Promise<string | undefined> {
  if (!outDir || outDir.trim().length === 0) {
    return undefined;
  }
  const realWorkspaceRoot = await resolveRealPath(workspaceRoot);
  const canonicalOutDir = await assertPathWithinBase(outDir, realWorkspaceRoot, realWorkspaceRoot, "outDir");
  const canonicalParent = await resolveRealPath(dirname(canonicalOutDir));
  if (!isPathWithinBase(canonicalParent, realWorkspaceRoot)) {
    throw new Error(
      `Invalid outDir parent: resolved path "${canonicalParent}" escapes allowed workspace "${realWorkspaceRoot}".`,
    );
  }
  return canonicalOutDir;
}

/**
 * Loop 1: Discovery and allowlist-gated repository forking.
 */
export async function runDiscoverLoop(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<DiscoverLoopReport> {
  const blueprint = findSectorBlueprint(input.sector);
  const query = (input.query || blueprint.searchQuery).trim();
  const execute = Boolean(input.execute);
  const allowlist = normalizeAllowlist(input.allowlist);
  const allowlistSet = new Set(allowlist);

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
      const forkCommand = `gh ${forkArgs.join(" ")}`;

      if (allowlistSet.size === 0) {
        forkTargets.push({
          repo: candidate.fullName,
          forkCommand,
          status: "blocked:allowlist-required",
        });
        continue;
      }

      if (!allowlistSet.has(candidate.fullName.toLowerCase())) {
        forkTargets.push({
          repo: candidate.fullName,
          forkCommand,
          status: "blocked:not-in-allowlist",
        });
        continue;
      }

      await runner("gh", forkArgs, input.orgRoot);
      forkTargets.push({
        repo: candidate.fullName,
        forkCommand,
        status: "forked-to-superhypersource",
      });
    }

    const totalCandidates = safeRepos.length;
    const forkedCount = forkTargets.filter((t) => t.status === "forked-to-superhypersource").length;
    const blockedCount = forkTargets.filter((t) => t.status.startsWith("blocked:")).length;
    const ratio = totalCandidates === 0 ? 100 : Math.round((forkedCount / totalCandidates) * 100);
    const ok = blockedCount === 0;

    return {
      loop: "discover",
      ok,
      mode: "executed",
      sector: blueprint,
      query,
      allowlist,
      searchCommand,
      forkTargets,
      metric: {
        name: "allowlisted_fork_rate",
        value: ratio,
        unit: "percent",
        passed: ok,
        threshold: 100,
        detail:
          totalCandidates === 0
            ? "0 permissive candidates returned; 0 forks executed"
            : `${forkedCount}/${totalCandidates} permissive candidate(s) allowlisted and forked (${blockedCount} blocked)`,
      },
    };
  }

  if (allowlist.length > 0) {
    for (const repo of allowlist) {
      forkTargets.push({
        repo,
        forkCommand: `gh repo fork ${repo} --org superhypersource --clone=false`,
        status: "planned (allowlisted; pass --execute with --approval-token to run)",
      });
    }
  } else {
    forkTargets.push({
      repo: "<allowlisted-owner/repo-required>",
      forkCommand: "gh repo fork <owner/repo> --org superhypersource --clone=false",
      status: "planned (provide --allowlist owner/repo and --approval-token before --execute)",
    });
  }

  const dryScore = allowlist.length > 0 ? 100 : 50;
  return {
    loop: "discover",
    ok: true,
    mode: "dry-run",
    sector: blueprint,
    query,
    allowlist,
    searchCommand,
    forkTargets,
    metric: {
      name: "allowlisted_fork_rate",
      value: dryScore,
      unit: "percent",
      passed: allowlist.length > 0,
      threshold: 100,
      detail:
        allowlist.length > 0
          ? `${allowlist.length} allowlisted target repo(s) ready for approval`
          : "Dry-run plan ready; add --allowlist owner/repo to authorize forks",
    },
  };
}

/**
 * Loop 2: Blueprint assembly with explicit repostitch availability check or real CLI invocation.
 * Never writes a silent repostitch.forge.json stub when repostitch is unavailable.
 */
export async function runAssembleLoop(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<AssembleLoopReport> {
  const blueprint = findSectorBlueprint(input.sector);
  const brandName = resolveSanitizedBrand(blueprint, input.brand);
  const execute = Boolean(input.execute);
  const whiteLabelEnv = buildWhiteLabelEnv(blueprint, brandName);
  const workspaceRoot = input.workspaceRoot ?? input.orgRoot;
  const targetOutDir = await resolveContainedOutDir(input.outDir, workspaceRoot);

  const realOrgRoot = await resolveRealPath(input.orgRoot);
  const repostitchRoot = resolve(realOrgRoot, "repostitch");
  const repostitchCliPath = resolve(repostitchRoot, "bin", "repostitch.mjs");
  const realRepostitchCli = await resolveRealPath(repostitchCliPath);
  if (!isPathWithinBase(realRepostitchCli, realOrgRoot)) {
    throw new Error(
      `Invalid repostitch CLI path: "${realRepostitchCli}" resolves outside organization root "${realOrgRoot}".`,
    );
  }
  const repostitchAvailable = await pathExists(realRepostitchCli);

  if (!execute) {
    const score = repostitchAvailable ? 100 : 50;
    return {
      loop: "assemble",
      ok: true,
      mode: "dry-run",
      sector: blueprint,
      brandName,
      repostitchRoot,
      repostitchCliPath,
      repostitchAvailable,
      invocationMode: repostitchAvailable ? "planned" : "unavailable",
      preset: blueprint.repostitchPreset,
      whiteLabelEnv,
      executed: false,
      outputDir: targetOutDir,
      ...(repostitchAvailable
        ? {}
        : {
            reason:
              "repostitch CLI entrypoint (repostitch/bin/repostitch.mjs) not found; dry-run only (no silent stub will be written).",
          }),
      metric: {
        name: "assembly_readiness_score",
        value: score,
        unit: "percent",
        passed: repostitchAvailable,
        threshold: 100,
        detail: repostitchAvailable
          ? `repostitch CLI available at ${repostitchCliPath}`
          : "Blueprint and white-label env valid, but repostitch CLI is unavailable",
      },
    };
  }

  if (!repostitchAvailable) {
    return {
      loop: "assemble",
      ok: false,
      mode: "executed",
      sector: blueprint,
      brandName,
      repostitchRoot,
      repostitchCliPath,
      repostitchAvailable: false,
      invocationMode: "unavailable",
      preset: blueprint.repostitchPreset,
      whiteLabelEnv,
      executed: false,
      outputDir: targetOutDir,
      reason:
        "repostitch CLI entrypoint (repostitch/bin/repostitch.mjs) is unavailable; refusing to write a silent repostitch.forge.json stub.",
      metric: {
        name: "assembly_readiness_score",
        value: 50,
        unit: "percent",
        passed: false,
        threshold: 100,
        detail: "repostitch CLI unavailable; 0 stub files written",
      },
    };
  }

  if (!targetOutDir) {
    return {
      loop: "assemble",
      ok: true,
      mode: "executed",
      sector: blueprint,
      brandName,
      repostitchRoot,
      repostitchCliPath,
      repostitchAvailable: true,
      invocationMode: "planned",
      preset: blueprint.repostitchPreset,
      whiteLabelEnv,
      executed: false,
      reason: "No outDir specified; repostitch CLI verified available without disk writes.",
      metric: {
        name: "assembly_readiness_score",
        value: 100,
        unit: "percent",
        passed: true,
        threshold: 100,
        detail: "repostitch CLI verified available; no outDir write requested",
      },
    };
  }

  const targetParent = dirname(targetOutDir);
  const targetName = basename(targetOutDir);
  await mkdir(targetParent, { recursive: true });
  const stagingParent = await mkdtemp(resolve(targetParent, ".super-forge-assemble-"));
  const stagingDir = resolve(stagingParent, targetName);
  const backupDir = resolve(stagingParent, ".backup");
  let movedExistingToBackup = false;

  try {
    await mkdir(stagingDir, { recursive: true });
    await runner(
      "node",
      [
        realRepostitchCli,
        "assemble",
        "--preset",
        blueprint.repostitchPreset,
        "--brand",
        brandName,
        "--sector",
        blueprint.id,
        "--out",
        stagingDir,
      ],
      realOrgRoot,
    );

    const targetExists = await pathExists(targetOutDir);
    if (targetExists) {
      await rename(targetOutDir, backupDir);
      movedExistingToBackup = true;
    }
    await rename(stagingDir, targetOutDir);
  } catch (err) {
    if (movedExistingToBackup) {
      await rename(backupDir, targetOutDir).catch(() => {});
    }
    throw err;
  } finally {
    await rm(stagingParent, { recursive: true, force: true });
  }

  return {
    loop: "assemble",
    ok: true,
    mode: "executed",
    sector: blueprint,
    brandName,
    repostitchRoot,
    repostitchCliPath,
    repostitchAvailable: true,
    invocationMode: "cli",
    preset: blueprint.repostitchPreset,
    whiteLabelEnv,
    executed: true,
    outputDir: targetOutDir,
    metric: {
      name: "assembly_readiness_score",
      value: 100,
      unit: "percent",
      passed: true,
      threshold: 100,
      detail: `repostitch CLI executed into ${targetOutDir}`,
    },
  };
}

/**
 * Loop 3: Containerization via devstack-box with strict canonical outDir containment
 * and atomic staging/rollback.
 */
export async function runContainerizeLoop(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<ContainerizeLoopReport> {
  const blueprint = findSectorBlueprint(input.sector);
  const brandName = resolveSanitizedBrand(blueprint, input.brand);
  const slug = brandName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "forged-app";
  const execute = Boolean(input.execute);
  const whiteLabelEnv = buildWhiteLabelEnv(blueprint, brandName);
  const workspaceRoot = input.workspaceRoot ?? input.orgRoot;
  const targetOutDir = await resolveContainedOutDir(input.outDir, workspaceRoot);

  const realOrgRoot = await resolveRealPath(input.orgRoot);
  const devstackCli = resolve(input.orgRoot, "devstack-box", "bin", "devstack.js");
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

      const targetExists = await pathExists(targetOutDir);
      if (targetExists) {
        await rename(targetOutDir, backupDir);
        movedExistingToBackup = true;
      }
      await rename(stagingDir, targetOutDir);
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

  const ok = !execute || !targetOutDir || containerExecuted;
  const metricValue = execute
    ? targetOutDir
      ? containerExecuted
        ? 100
        : 0
      : 100
    : 100;

  return {
    loop: "containerize",
    ok,
    mode: execute ? "executed" : "dry-run",
    sector: blueprint,
    brandName,
    devstackCommand,
    pack: blueprint.devstackPack,
    executed: containerExecuted,
    outputDir: targetOutDir,
    metric: {
      name: "container_readiness_score",
      value: metricValue,
      unit: "percent",
      passed: ok,
      threshold: 100,
      detail: containerExecuted
        ? `Container pack "${blueprint.devstackPack}" staged and written to ${targetOutDir}`
        : `Container pack "${blueprint.devstackPack}" planned`,
    },
  };
}

/**
 * Loop 4 metric computation for doctor + secret scan + mesh verification.
 */
export function computeVerifyMetric(
  doctor: DoctorReport,
  secretScan: SecretScanReport,
  mesh: MeshReport,
  meshOk: boolean,
): LoopEvaluationMetric {
  const doctorPassed = doctor.checks.filter((c) => c.ok).length;
  const totalGates = doctor.checks.length + 2; // doctor checks + secretScan + mesh
  const passedGates = doctorPassed + (secretScan.passed ? 1 : 0) + (meshOk ? 1 : 0);
  const value = totalGates > 0 ? Math.round((passedGates / totalGates) * 100) : 0;
  const passed = passedGates === totalGates;

  return {
    name: "verification_pass_rate",
    value,
    unit: "percent",
    passed,
    threshold: 100,
    detail: `${passedGates}/${totalGates} verification gates passed (doctor ${doctorPassed}/${doctor.checks.length}, scan ${secretScan.passed ? "pass" : "fail"}, mesh ${meshOk ? "pass" : "fail"} [${mesh.mcpReadyCount}/${mesh.nodeCount} MCP])`,
  };
}

export async function runForgePipeline(
  input: ForgeInput,
  runner: CommandRunner = defaultCommandRunner,
): Promise<{
  mode: "dry-run" | "executed";
  sector: SectorBlueprint;
  brandName: string;
  loops: {
    discover: DiscoverLoopReport;
    assemble: AssembleLoopReport;
    containerize: ContainerizeLoopReport;
  };
  stages: {
    discoverAndFork: {
      searchCommand: string;
      allowlist: string[];
      forkTargets: Array<{ repo: string; forkCommand: string; status: string }>;
      metric: LoopEvaluationMetric;
    };
    stitchAssembly: {
      repostitchRoot: string;
      repostitchCliPath: string;
      repostitchAvailable: boolean;
      invocationMode: "cli" | "planned" | "unavailable";
      preset: string;
      whiteLabelEnv: Record<string, string>;
      executed: boolean;
      reason?: string;
      metric: LoopEvaluationMetric;
    };
    containerize: {
      devstackCommand: string;
      pack: string;
      executed: boolean;
      outputDir?: string;
      metric: LoopEvaluationMetric;
    };
  };
}> {
  const workspaceRoot = input.workspaceRoot ?? input.orgRoot;
  // Validate canonical outDir containment upfront before running any loop
  const containedOutDir = await resolveContainedOutDir(input.outDir, workspaceRoot);
  const normalizedInput: ForgeInput = {
    ...input,
    workspaceRoot,
    outDir: containedOutDir,
  };

  const discover = await runDiscoverLoop(normalizedInput, runner);
  const assemble = await runAssembleLoop(
    {
      ...normalizedInput,
      // When running full pipeline with containerize, assemble checks availability/invokes repostitch
      // without clobbering containerize's staging dir if containerize will write outDir.
      outDir: normalizedInput.execute && containedOutDir ? undefined : containedOutDir,
    },
    runner,
  );
  const containerize = await runContainerizeLoop(normalizedInput, runner);

  return {
    mode: normalizedInput.execute ? "executed" : "dry-run",
    sector: discover.sector,
    brandName: assemble.brandName,
    loops: {
      discover,
      assemble,
      containerize,
    },
    stages: {
      discoverAndFork: {
        searchCommand: discover.searchCommand,
        allowlist: discover.allowlist,
        forkTargets: discover.forkTargets,
        metric: discover.metric,
      },
      stitchAssembly: {
        repostitchRoot: assemble.repostitchRoot,
        repostitchCliPath: assemble.repostitchCliPath,
        repostitchAvailable: assemble.repostitchAvailable,
        invocationMode: assemble.invocationMode,
        preset: assemble.preset,
        whiteLabelEnv: assemble.whiteLabelEnv,
        executed: assemble.executed,
        ...(assemble.reason ? { reason: assemble.reason } : {}),
        metric: assemble.metric,
      },
      containerize: {
        devstackCommand: containerize.devstackCommand,
        pack: containerize.pack,
        executed: containerize.executed,
        outputDir: containerize.outputDir,
        metric: containerize.metric,
      },
    },
  };
}
