import { access, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  ReaEngineerAction,
  ReaFinding,
  ReaIterationTrace,
  ReaLoopReport,
  ReaStopReason,
} from "../types.ts";

export const DEFAULT_REA_MAX_ITERATIONS = 3;
export const HARD_MAX_REA_ITERATIONS = 5;
export const DEFAULT_REA_TIMEOUT_MS = 15_000;
export const HARD_MAX_REA_TIMEOUT_MS = 60_000;

export interface ReaResearchSnapshot<TAudit> {
  passed: boolean;
  findings: ReaFinding[];
  nextActions: string[];
  audit: TAudit;
}

export interface ReaLoopOptions<TAudit> {
  maxIterations?: number;
  timeoutMs?: number;
  autoRemediate?: boolean;
  now?: () => number;
  research: (iteration: number) => Promise<ReaResearchSnapshot<TAudit>>;
  engineer?: (
    findings: ReaFinding[],
    nextActions: string[],
    iteration: number,
  ) => Promise<ReaEngineerAction[]>;
}

function clampMaxIterations(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_REA_MAX_ITERATIONS;
  }
  const rounded = Math.floor(raw);
  if (rounded < 1) return 1;
  if (rounded > HARD_MAX_REA_ITERATIONS) return HARD_MAX_REA_ITERATIONS;
  return rounded;
}

function clampTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_REA_TIMEOUT_MS;
  }
  const rounded = Math.floor(raw);
  if (rounded < 1) return 1;
  if (rounded > HARD_MAX_REA_TIMEOUT_MS) return HARD_MAX_REA_TIMEOUT_MS;
  return rounded;
}

function computeFindingSignature(findings: ReaFinding[]): string {
  return findings
    .map((f) => `${f.source}:${f.id}`)
    .sort()
    .join("|");
}

/**
 * Bounded Research -> Engineer -> Audit (REA) verification loop.
 * Enforces hard iteration caps (<= 5), finite wall-clock timeout,
 * and no-progress stop detection so autonomous agents cannot spin indefinitely.
 */
export async function runReaLoop<TAudit>(
  options: ReaLoopOptions<TAudit>,
): Promise<ReaLoopReport<TAudit>> {
  const maxIterations = clampMaxIterations(options.maxIterations);
  const timeoutMs = clampTimeoutMs(options.timeoutMs);
  const now = options.now ?? (() => Date.now());
  const startMs = now();
  const deadlineMs = startMs + timeoutMs;

  const trace: ReaIterationTrace[] = [];
  let stopReason: ReaStopReason = "max_iterations";
  let lastSnapshot: ReaResearchSnapshot<TAudit> | null = null;

  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    if (iteration > 1 && now() >= deadlineMs) {
      stopReason = "timeout";
      break;
    }

    const iterStartMs = now();
    const startedAt = new Date(iterStartMs).toISOString();

    // 1. RESEARCH
    const researchSnap = await options.research(iteration);
    lastSnapshot = researchSnap;
    const preSignature = computeFindingSignature(researchSnap.findings);

    if (researchSnap.passed) {
      trace.push({
        iteration,
        startedAt,
        durationMs: Math.max(0, now() - iterStartMs),
        research: {
          findingCount: researchSnap.findings.length,
          findings: researchSnap.findings,
          nextActions: researchSnap.nextActions,
        },
        engineer: {
          attempted: false,
          actions: [],
        },
        audit: {
          passed: true,
          remainingFindings: 0,
          findingSignature: preSignature,
        },
      });
      stopReason = "passed";
      break;
    }

    if (!options.autoRemediate || !options.engineer) {
      trace.push({
        iteration,
        startedAt,
        durationMs: Math.max(0, now() - iterStartMs),
        research: {
          findingCount: researchSnap.findings.length,
          findings: researchSnap.findings,
          nextActions: researchSnap.nextActions,
        },
        engineer: {
          attempted: false,
          actions: [],
        },
        audit: {
          passed: false,
          remainingFindings: researchSnap.findings.length,
          findingSignature: preSignature,
        },
      });
      stopReason = "no_remediation_available";
      break;
    }

    if (now() >= deadlineMs) {
      trace.push({
        iteration,
        startedAt,
        durationMs: Math.max(0, now() - iterStartMs),
        research: {
          findingCount: researchSnap.findings.length,
          findings: researchSnap.findings,
          nextActions: researchSnap.nextActions,
        },
        engineer: {
          attempted: false,
          actions: [],
        },
        audit: {
          passed: false,
          remainingFindings: researchSnap.findings.length,
          findingSignature: preSignature,
        },
      });
      stopReason = "timeout";
      break;
    }

    // 2. ENGINEER (bounded, local, reversible fixes only)
    const actions = await options.engineer(
      researchSnap.findings,
      researchSnap.nextActions,
      iteration,
    );
    const appliedAny = actions.some((action) => action.applied);

    if (!appliedAny) {
      trace.push({
        iteration,
        startedAt,
        durationMs: Math.max(0, now() - iterStartMs),
        research: {
          findingCount: researchSnap.findings.length,
          findings: researchSnap.findings,
          nextActions: researchSnap.nextActions,
        },
        engineer: {
          attempted: true,
          actions,
        },
        audit: {
          passed: false,
          remainingFindings: researchSnap.findings.length,
          findingSignature: preSignature,
        },
      });
      stopReason = "no_remediation_available";
      break;
    }

    if (now() >= deadlineMs) {
      trace.push({
        iteration,
        startedAt,
        durationMs: Math.max(0, now() - iterStartMs),
        research: {
          findingCount: researchSnap.findings.length,
          findings: researchSnap.findings,
          nextActions: researchSnap.nextActions,
        },
        engineer: {
          attempted: true,
          actions,
        },
        audit: {
          passed: false,
          remainingFindings: researchSnap.findings.length,
          findingSignature: preSignature,
        },
      });
      stopReason = "timeout";
      break;
    }

    // 3. AUDIT
    const postSnap = await options.research(iteration);
    lastSnapshot = postSnap;
    const postSignature = computeFindingSignature(postSnap.findings);

    trace.push({
      iteration,
      startedAt,
      durationMs: Math.max(0, now() - iterStartMs),
      research: {
        findingCount: researchSnap.findings.length,
        findings: researchSnap.findings,
        nextActions: researchSnap.nextActions,
      },
      engineer: {
        attempted: true,
        actions,
      },
      audit: {
        passed: postSnap.passed,
        remainingFindings: postSnap.findings.length,
        findingSignature: postSignature,
      },
    });

    if (postSnap.passed) {
      stopReason = "passed";
      break;
    }

    if (postSignature === preSignature) {
      stopReason = "no_progress";
      break;
    }

    if (iteration === maxIterations) {
      stopReason = "max_iterations";
    }
  }

  if (lastSnapshot === null) {
    lastSnapshot = await options.research(1);
  }

  return {
    passed: lastSnapshot.passed,
    iterationsRun: trace.length,
    maxIterations,
    timeoutMs,
    elapsedMs: Math.max(0, now() - startMs),
    stopReason,
    trace,
    finalAudit: lastSnapshot.audit,
  };
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Local, reversible Manifesto scaffolding remediations for REA Engineer phase.
 * Never executes remote commands or `gh repo fork`.
 */
export async function remediateLocalManifestoFindings(
  targetDir: string,
  findings: ReaFinding[],
): Promise<ReaEngineerAction[]> {
  const actions: ReaEngineerAction[] = [];

  for (const finding of findings) {
    if (finding.source !== "doctor" || !finding.fixable) continue;

    if (finding.id === "doctor:missing:AGENTS.md") {
      const dest = resolve(targetDir, "AGENTS.md");
      if (!(await fileExists(dest))) {
        await writeFile(
          dest,
          "# AGENTS.md\n\nLocal agent and contributor guidelines.\n",
          "utf8",
        );
        actions.push({
          findingId: finding.id,
          action: "create-agents-md",
          applied: true,
          reversible: true,
          detail: `Created ${dest}`,
        });
      }
    } else if (finding.id === "doctor:missing:LICENSE") {
      const dest = resolve(targetDir, "LICENSE");
      if (!(await fileExists(dest))) {
        await writeFile(
          dest,
          "MIT License\n\nCopyright (c) superhypersource\n",
          "utf8",
        );
        actions.push({
          findingId: finding.id,
          action: "create-license",
          applied: true,
          reversible: true,
          detail: `Created ${dest}`,
        });
      }
    } else if (finding.id === "doctor:missing:.gitignore") {
      const dest = resolve(targetDir, ".gitignore");
      if (!(await fileExists(dest))) {
        await writeFile(
          dest,
          "node_modules/\ndist/\n.env\n.env.*\n!.env.example\n",
          "utf8",
        );
        actions.push({
          findingId: finding.id,
          action: "create-gitignore",
          applied: true,
          reversible: true,
          detail: `Created ${dest}`,
        });
      }
    } else if (finding.id === "doctor:missing:design") {
      const dest = resolve(targetDir, "design");
      if (!(await fileExists(dest))) {
        await mkdir(dest, { recursive: true });
        actions.push({
          findingId: finding.id,
          action: "create-design-dir",
          applied: true,
          reversible: true,
          detail: `Created ${dest}`,
        });
      }
    }
  }

  return actions;
}
