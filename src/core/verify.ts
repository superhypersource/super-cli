import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { delimiter, resolve } from "node:path";

export const DEFAULT_GATE_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_OUTPUT_CHARS = 4_096;
const RECURSION_GUARD_ENV = "SUPER_VERIFY_ACTIVE_DIRS";

export interface VerificationGateSpec {
  name: string;
  command: string;
  cmd: string;
  args: string[];
}

export interface VerificationGateResult {
  name: string;
  command: string;
  status: "passed" | "failed" | "timed_out" | "error" | "skipped";
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface VerificationGatesReport {
  targetDir: string;
  passed: boolean;
  total: number;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  gates: VerificationGateResult[];
}

export interface RunVerificationGatesOptions {
  timeoutMs?: number;
  maxOutputChars?: number;
  env?: NodeJS.ProcessEnv;
}

const NPM_SCRIPTS_TO_CHECK = ["typecheck", "test", "build"] as const;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function detectVerificationGates(targetDir: string): Promise<VerificationGateSpec[]> {
  const resolvedDir = resolve(targetDir);
  const gates: VerificationGateSpec[] = [];
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

  const pkgPath = resolve(resolvedDir, "package.json");
  if (await fileExists(pkgPath)) {
    try {
      const raw = await readFile(pkgPath, "utf8");
      const pkg = JSON.parse(raw) as { scripts?: Record<string, unknown> };
      const scripts = pkg && typeof pkg === "object" && pkg.scripts && typeof pkg.scripts === "object"
        ? pkg.scripts
        : null;
      if (scripts) {
        for (const scriptName of NPM_SCRIPTS_TO_CHECK) {
          const scriptVal = scripts[scriptName];
          if (typeof scriptVal === "string" && scriptVal.trim().length > 0) {
            gates.push({
              name: scriptName,
              command: `npm run ${scriptName}`,
              cmd: npmCmd,
              args: ["run", scriptName],
            });
          }
        }
      }
    } catch {
      // Ignore malformed package.json here; gate detection stays non-fatal.
    }
  }

  const cargoPath = resolve(resolvedDir, "Cargo.toml");
  if (await fileExists(cargoPath)) {
    gates.push({
      name: "cargo test",
      command: "cargo test",
      cmd: "cargo",
      args: ["test"],
    });
  }

  return gates;
}

function appendBounded(
  current: string,
  chunk: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (current.length >= maxChars) {
    return { text: current, truncated: true };
  }
  const remaining = maxChars - current.length;
  if (chunk.length <= remaining) {
    return { text: current + chunk, truncated: false };
  }
  return { text: current + chunk.slice(0, remaining), truncated: true };
}

function finalizeOutput(text: string, truncated: boolean): string {
  const trimmed = text.trim();
  if (!truncated) return trimmed;
  return trimmed.length > 0 ? `${trimmed}\n...[truncated]` : "...[truncated]";
}

function executeGateProcess(
  spec: VerificationGateSpec,
  cwd: string,
  timeoutMs: number,
  maxOutputChars: number,
  env: NodeJS.ProcessEnv,
): Promise<VerificationGateResult> {
  return new Promise((resolveResult) => {
    const startTime = Date.now();
    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;

    const useProcessGroup = process.platform !== "win32";
    const child = spawn(spec.cmd, spec.args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: useProcessGroup,
      windowsHide: true,
    });

    const killChildTree = (signal: NodeJS.Signals) => {
      try {
        if (useProcessGroup && typeof child.pid === "number") {
          process.kill(-child.pid, signal);
        } else {
          child.kill(signal);
        }
      } catch {
        // Process may already have exited.
      }
    };

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      killChildTree("SIGTERM");
      killTimer = setTimeout(() => {
        if (!settled) {
          killChildTree("SIGKILL");
        }
      }, 1_000);
      killTimer.unref?.();
    }, timeoutMs);
    timeoutTimer.unref?.();

    const finish = (result: VerificationGateResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      resolveResult(result);
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const next = appendBounded(stdout, chunk, maxOutputChars);
      stdout = next.text;
      if (next.truncated) stdoutTruncated = true;
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      const next = appendBounded(stderr, chunk, maxOutputChars);
      stderr = next.text;
      if (next.truncated) stderrTruncated = true;
    });

    child.once("error", (err) => {
      const durationMs = Date.now() - startTime;
      const errOut = stderr ? `${stderr}\n${err.message}` : err.message;
      finish({
        name: spec.name,
        command: spec.command,
        status: "error",
        ok: false,
        exitCode: null,
        durationMs,
        stdout: finalizeOutput(stdout, stdoutTruncated),
        stderr: finalizeOutput(errOut, stderrTruncated),
      });
    });

    child.once("close", (code) => {
      const durationMs = Date.now() - startTime;
      const finalStdout = finalizeOutput(stdout, stdoutTruncated);
      const finalStderr = finalizeOutput(stderr, stderrTruncated);

      if (timedOut) {
        finish({
          name: spec.name,
          command: spec.command,
          status: "timed_out",
          ok: false,
          exitCode: code,
          durationMs,
          stdout: finalStdout,
          stderr: finalStderr || `Gate timed out after ${timeoutMs}ms`,
          timedOut: true,
        });
        return;
      }

      const ok = code === 0;
      finish({
        name: spec.name,
        command: spec.command,
        status: ok ? "passed" : "failed",
        ok,
        exitCode: code,
        durationMs,
        stdout: finalStdout,
        stderr: finalStderr,
      });
    });
  });
}

export async function runVerificationGates(
  targetDir: string,
  options: RunVerificationGatesOptions = {},
): Promise<VerificationGatesReport> {
  const resolvedDir = resolve(targetDir);
  const timeoutMs = options.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const baseEnv = options.env ?? process.env;

  const specs = await detectVerificationGates(resolvedDir);
  const activeRaw = baseEnv[RECURSION_GUARD_ENV] ?? "";
  const activeDirs = new Set(activeRaw.split(delimiter).filter(Boolean));

  const gates: VerificationGateResult[] = [];
  if (activeDirs.has(resolvedDir)) {
    for (const spec of specs) {
      gates.push({
        name: spec.name,
        command: spec.command,
        status: "skipped",
        ok: true,
        exitCode: 0,
        durationMs: 0,
        stdout: "",
        stderr: "Skipped to prevent recursive verification of active target directory.",
      });
    }
  } else {
    activeDirs.add(resolvedDir);
    const childEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      [RECURSION_GUARD_ENV]: Array.from(activeDirs).join(delimiter),
    };
    for (const spec of specs) {
      const res = await executeGateProcess(spec, resolvedDir, timeoutMs, maxOutputChars, childEnv);
      gates.push(res);
    }
  }

  const passedCount = gates.filter((g) => g.status === "passed").length;
  const skippedCount = gates.filter((g) => g.status === "skipped").length;
  const failedCount = gates.filter((g) => !g.ok).length;

  return {
    targetDir: resolvedDir,
    passed: failedCount === 0,
    total: gates.length,
    passedCount,
    failedCount,
    skippedCount,
    gates,
  };
}
