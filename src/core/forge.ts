import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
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

export type ForgeProvider = "github" | "forgejo" | "gitea" | "gitlab" | "generic";

export interface CandidateRepo {
  fullName: string;
  license?: { spdx_id?: string | null; key?: string | null } | string | null;
  stargazersCount?: number;
  url?: string;
  cloneUrl?: string;
}

export interface ForgeInput {
  sector?: string;
  query?: string;
  brand?: string;
  outDir?: string;
  orgRoot: string;
  execute?: boolean;
  forge?: ForgeProvider;
  forgeHost?: string;
  targetOrg?: string;
  token?: string;
  repos?: string[];
  fetchImpl?: typeof fetch;
}

export interface CommandRunner {
  (cmd: string, args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }>;
}

export interface ForgeAdapter {
  provider: ForgeProvider;
  host: string;
  targetOrg: string;
  describeSearch(query: string): string;
  describeFork(repo: string): string;
  searchRepos(query: string): Promise<CandidateRepo[]>;
  forkOrCloneRepo(candidate: CandidateRepo): Promise<{ repo: string; forkCommand: string; status: string }>;
}

const VALID_PROVIDERS = new Set<ForgeProvider>(["github", "forgejo", "gitea", "gitlab", "generic"]);

function normalizeForgeOrigin(rawHost: string | undefined, provider: ForgeProvider): string {
  const defaultHost =
    provider === "gitlab"
      ? "https://gitlab.com"
      : provider === "forgejo" || provider === "gitea"
        ? "https://codeberg.org"
        : "https://github.com";
  const candidate = (rawHost || defaultHost).trim().replace(/\/+$/, "");
  if (!candidate) return defaultHost;
  if (/^https?:\/\//i.test(candidate)) return candidate;
  return `https://${candidate}`;
}

export function resolveForgeProvider(
  explicitProvider?: string,
  forgeHost?: string,
): ForgeProvider {
  if (explicitProvider) {
    const normalized = explicitProvider.trim().toLowerCase() as ForgeProvider;
    if (!VALID_PROVIDERS.has(normalized)) {
      throw new Error(
        `Unknown forge provider "${explicitProvider}". Valid providers: ${Array.from(VALID_PROVIDERS).join(", ")}`,
      );
    }
    return normalized;
  }
  const hostLower = (forgeHost || "").trim().toLowerCase();
  if (hostLower.includes("gitlab")) return "gitlab";
  if (hostLower.includes("codeberg") || hostLower.includes("forgejo")) return "forgejo";
  if (hostLower.includes("gitea")) return "gitea";
  if (hostLower && !hostLower.includes("github.com")) return "generic";
  return "github";
}

function resolveHostToken(provider: ForgeProvider, explicitToken?: string): string | undefined {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  if (provider === "github") return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined;
  if (provider === "gitlab") return process.env.GITLAB_TOKEN || undefined;
  if (provider === "forgejo") return process.env.FORGEJO_TOKEN || process.env.GITEA_TOKEN || undefined;
  if (provider === "gitea") return process.env.GITEA_TOKEN || process.env.FORGEJO_TOKEN || undefined;
  return undefined;
}

export function createForgeAdapter(
  options: {
    provider: ForgeProvider;
    host: string;
    targetOrg: string;
    orgRoot: string;
    token?: string;
    repos?: string[];
  },
  runner: CommandRunner = defaultCommandRunner,
  fetchImpl: typeof fetch = fetch,
): ForgeAdapter {
  const { provider, targetOrg, orgRoot, repos = [] } = options;
  const origin = normalizeForgeOrigin(options.host, provider);
  const token = resolveHostToken(provider, options.token);

  if (provider === "github") {
    const apiBase =
      origin === "https://github.com" ? "https://api.github.com" : `${origin}/api/v3`;

    const buildSearchArgs = (query: string) => [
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

    return {
      provider,
      host: origin,
      targetOrg,
      describeSearch: (query) => `gh ${buildSearchArgs(query).join(" ")}`,
      describeFork: (repo) => `gh repo fork ${repo} --org ${targetOrg} --clone=false`,
      async searchRepos(query) {
        const searchArgs = buildSearchArgs(query);
        try {
          const searchRes = await runner("gh", searchArgs, orgRoot);
          return JSON.parse(searchRes.stdout || "[]") as CandidateRepo[];
        } catch (ghErr) {
          // Fallback to GitHub REST API if gh CLI is unavailable
          const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
          if (token) headers.Authorization = `Bearer ${token}`;
          const restUrl = `${apiBase}/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=5`;
          const res = await fetchImpl(restUrl, { headers }).catch(() => null);
          if (!res || !res.ok) {
            throw ghErr;
          }
          const payload = (await res.json()) as {
            items?: Array<{
              full_name: string;
              license?: { spdx_id?: string | null; key?: string | null } | null;
              stargazers_count?: number;
              html_url?: string;
              clone_url?: string;
            }>;
          };
          return (payload.items ?? []).map((item) => ({
            fullName: item.full_name,
            license: item.license ?? null,
            stargazersCount: item.stargazers_count,
            url: item.html_url,
            cloneUrl: item.clone_url,
          }));
        }
      },
      async forkOrCloneRepo(candidate) {
        const forkArgs = ["repo", "fork", candidate.fullName, "--org", targetOrg, "--clone=false"];
        try {
          await runner("gh", forkArgs, orgRoot);
          return {
            repo: candidate.fullName,
            forkCommand: `gh ${forkArgs.join(" ")}`,
            status: `forked-to-${targetOrg}`,
          };
        } catch (ghErr) {
          if (!token) throw ghErr;
          const [owner, repo] = candidate.fullName.split("/");
          const forkUrl = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/forks`;
          const res = await fetchImpl(forkUrl, {
            method: "POST",
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ organization: targetOrg }),
          });
          if (!res.ok) {
            throw new Error(`GitHub REST fork failed (${res.status})`);
          }
          return {
            repo: candidate.fullName,
            forkCommand: `POST ${forkUrl} (organization=${targetOrg})`,
            status: `forked-to-${targetOrg}`,
          };
        }
      },
    };
  }

  if (provider === "forgejo" || provider === "gitea") {
    return {
      provider,
      host: origin,
      targetOrg,
      describeSearch: (query) =>
        `GET ${origin}/api/v1/repos/search?q=${encodeURIComponent(query)}&limit=5`,
      describeFork: (repo) =>
        `POST ${origin}/api/v1/repos/${repo}/forks (organization=${targetOrg})`,
      async searchRepos(query) {
        const headers: Record<string, string> = { Accept: "application/json" };
        if (token) headers.Authorization = `token ${token}`;
        const url = `${origin}/api/v1/repos/search?q=${encodeURIComponent(query)}&limit=5`;
        const res = await fetchImpl(url, { headers });
        if (!res.ok) {
          throw new Error(`${provider} search failed (${res.status})`);
        }
        const payload = (await res.json()) as {
          data?: Array<{
            full_name: string;
            stars_count?: number;
            html_url?: string;
            clone_url?: string;
            license?: string | { spdx_id?: string | null } | null;
          }>;
        };
        return (payload.data ?? []).map((item) => ({
          fullName: item.full_name,
          license: item.license ?? null,
          stargazersCount: item.stars_count,
          url: item.html_url,
          cloneUrl: item.clone_url,
        }));
      },
      async forkOrCloneRepo(candidate) {
        const [owner, repo] = candidate.fullName.split("/");
        const forkUrl = `${origin}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/forks`;
        const headers: Record<string, string> = {
          Accept: "application/json",
          "Content-Type": "application/json",
        };
        if (token) headers.Authorization = `token ${token}`;
        const res = await fetchImpl(forkUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({ organization: targetOrg }),
        });
        if (!res.ok) {
          throw new Error(`${provider} fork failed (${res.status})`);
        }
        return {
          repo: candidate.fullName,
          forkCommand: `POST ${forkUrl} (organization=${targetOrg})`,
          status: `forked-to-${targetOrg}`,
        };
      },
    };
  }

  if (provider === "gitlab") {
    return {
      provider,
      host: origin,
      targetOrg,
      describeSearch: (query) =>
        `GET ${origin}/api/v4/projects?search=${encodeURIComponent(query)}&per_page=5&license=true`,
      describeFork: (repo) =>
        `POST ${origin}/api/v4/projects/${encodeURIComponent(repo)}/fork (namespace_path=${targetOrg})`,
      async searchRepos(query) {
        const headers: Record<string, string> = { Accept: "application/json" };
        if (token) headers["PRIVATE-TOKEN"] = token;
        const url = `${origin}/api/v4/projects?search=${encodeURIComponent(query)}&per_page=5&license=true`;
        const res = await fetchImpl(url, { headers });
        if (!res.ok) {
          throw new Error(`GitLab search failed (${res.status})`);
        }
        const items = (await res.json()) as Array<{
          path_with_namespace: string;
          star_count?: number;
          web_url?: string;
          http_url_to_repo?: string;
          license?: { key?: string | null; name?: string | null } | null;
        }>;
        return items.map((item) => ({
          fullName: item.path_with_namespace,
          license: item.license ? { key: item.license.key, spdx_id: item.license.key } : null,
          stargazersCount: item.star_count,
          url: item.web_url,
          cloneUrl: item.http_url_to_repo,
        }));
      },
      async forkOrCloneRepo(candidate) {
        const encoded = encodeURIComponent(candidate.fullName);
        const forkUrl = `${origin}/api/v4/projects/${encoded}/fork`;
        const headers: Record<string, string> = {
          Accept: "application/json",
          "Content-Type": "application/json",
        };
        if (token) headers["PRIVATE-TOKEN"] = token;
        const res = await fetchImpl(forkUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({ namespace_path: targetOrg }),
        });
        if (!res.ok) {
          throw new Error(`GitLab fork failed (${res.status})`);
        }
        return {
          repo: candidate.fullName,
          forkCommand: `POST ${forkUrl} (namespace_path=${targetOrg})`,
          status: `forked-to-${targetOrg}`,
        };
      },
    };
  }

  // Generic Git clone fallback when forge search/fork APIs are unavailable
  return {
    provider: "generic",
    host: origin,
    targetOrg,
    describeSearch: (query) =>
      `git ls-remote (generic Git fallback; no forge search API for "${query}")`,
    describeFork: (repo) => `git clone --depth 1 ${repo}`,
    async searchRepos() {
      return repos.map((repoUrl) => {
        const cleaned = repoUrl.trim().replace(/\/+$/, "");
        const tail = cleaned.split(/[/:]/).filter(Boolean).slice(-2).join("/").replace(/\.git$/i, "");
        return {
          fullName: tail || cleaned,
          license: "mit",
          url: cleaned,
          cloneUrl: cleaned,
        };
      });
    },
    async forkOrCloneRepo(candidate) {
      const cloneUrl = candidate.cloneUrl || candidate.url || candidate.fullName;
      const folderName =
        candidate.fullName.split("/").pop()?.replace(/[^a-zA-Z0-9_-]/g, "-") || "cloned-repo";
      const dest = resolve(orgRoot, ".forge-clones", folderName);
      const cloneArgs = ["clone", "--depth", "1", cloneUrl, dest];
      await runner("git", cloneArgs, orgRoot);
      return {
        repo: candidate.fullName,
        forkCommand: `git ${cloneArgs.join(" ")}`,
        status: `cloned-local-${folderName}`,
      };
    },
  };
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
  forge: {
    provider: ForgeProvider;
    host: string;
    targetOrg: string;
  };
  stages: {
    discoverAndFork: {
      provider: ForgeProvider;
      host: string;
      targetOrg: string;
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
  const brandName = (input.brand || `${blueprint.id}-studio`).trim();
  const slug = brandName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "forged-app";
  const execute = Boolean(input.execute);

  const provider = resolveForgeProvider(input.forge, input.forgeHost);
  const targetOrg = (input.targetOrg || process.env.SUPER_FORGE_ORG || "superhypersource").trim();
  const adapter = createForgeAdapter(
    {
      provider,
      host: input.forgeHost || "",
      targetOrg,
      orgRoot: input.orgRoot,
      token: input.token,
      repos: input.repos,
    },
    runner,
    input.fetchImpl,
  );

  const searchCommand = adapter.describeSearch(query);
  const forkTargets: Array<{ repo: string; forkCommand: string; status: string }> = [];

  if (execute) {
    try {
      const rawList = await adapter.searchRepos(query);
      const safeRepos =
        provider === "generic" ? rawList.slice(0, 2) : filterPermissiveRepos(rawList).slice(0, 2);
      for (const candidate of safeRepos) {
        const result = await adapter.forkOrCloneRepo(candidate);
        forkTargets.push(result);
      }
      if (safeRepos.length === 0 && provider === "generic") {
        forkTargets.push({
          repo: "generic-git-fallback",
          forkCommand: adapter.describeFork("<git-remote-url>"),
          status: "skipped: pass explicit repos for generic git clone fallback",
        });
      }
    } catch (err) {
      forkTargets.push({
        repo: `${provider}-discovery`,
        forkCommand: searchCommand,
        status: `skipped: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  } else {
    forkTargets.push({
      repo: "<discovered-mit-or-apache-repo>",
      forkCommand: adapter.describeFork("<owner/repo>"),
      status: `planned (pass --execute to run ${provider} search + fork/clone)`,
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
    await mkdir(targetOutDir, { recursive: true });
    const manifestPath = resolve(targetOutDir, "repostitch.forge.json");
    await writeFile(
      manifestPath,
      JSON.stringify(
        {
          productName: brandName,
          sector: blueprint.id,
          forge: {
            provider: adapter.provider,
            host: adapter.host,
            targetOrg: adapter.targetOrg,
          },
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
    writtenManifest = manifestPath;

    // Seed README & .env.example before running devstack-box --scan --write
    await writeFile(
      resolve(targetOutDir, ".env.example"),
      Object.entries(whiteLabelEnv)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n") + "\n",
      "utf8",
    );

    const devstackArgs = [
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
    ];
    await runner("node", devstackArgs, input.orgRoot);
    containerExecuted = true;
  }

  const devstackCommand = targetOutDir
    ? `node "${devstackCli}" --scan "${targetOutDir}" --write`
    : `node "${devstackCli}" --pack ${blueprint.devstackPack} --brand "${brandName}" --name ${slug}`;

  return {
    mode: execute ? "executed" : "dry-run",
    sector: blueprint,
    brandName,
    forge: {
      provider: adapter.provider,
      host: adapter.host,
      targetOrg: adapter.targetOrg,
    },
    stages: {
      discoverAndFork: {
        provider: adapter.provider,
        host: adapter.host,
        targetOrg: adapter.targetOrg,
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
