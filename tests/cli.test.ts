import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, constants, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { parseCliArgs, runCli } from "../src/cli.ts";
import { CORE_TOOLS } from "../src/core/tools.ts";

const execFileAsync = promisify(execFile);

function createTestIo(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      cwd,
      stdout: (line: string) => out.push(line),
      stderr: (line: string) => err.push(line),
    },
  };
}

test("parseCliArgs parses commands and flags", () => {
  const parsed = parseCliArgs(["doctor", "--path", "./repo", "--json"]);
  assert.equal(parsed.command, "doctor");
  assert.equal(parsed.path, "./repo");
  assert.equal(parsed.json, true);
});

test("runCli status --json returns runtime metadata", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const { out, err, io } = createTestIo(repoRoot);
  const code = await runCli(["status", "--json"], io);

  assert.equal(code, 0);
  assert.equal(err.length, 0);
  const payload = JSON.parse(out.join("\n"));
  assert.equal(payload.ok, true);
  assert.equal(payload.data.backend, "phase1-ts");
});

test("runCli doctor passes on super-cli repo and reports design/LICENSE and pre-push hook checks", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const { out, io } = createTestIo(repoRoot);
  const code = await runCli(["doctor", "--json"], io);

  assert.equal(code, 0);
  const payload = JSON.parse(out.join("\n"));
  assert.equal(payload.ok, true);
  assert.equal(payload.data.healthy, true);
  const checks = payload.data.checks as Array<{ name: string; ok: boolean }>;
  const designLicense = checks.find((c) => c.name === "design/LICENSE");
  assert.ok(designLicense && designLicense.ok === true);
  assert.ok(checks.some((c) => c.name === ".git/hooks/pre-push"));
});

test("runCli doctor fails when design/LICENSE is missing", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-doctor-missing-"));
  try {
    await Promise.all([
      writeFile(join(tempDir, "AGENTS.md"), "# Agents\n", "utf8"),
      writeFile(join(tempDir, "LICENSE"), "MIT\n", "utf8"),
      writeFile(join(tempDir, ".gitignore"), "node_modules/\n", "utf8"),
      mkdir(join(tempDir, "design"), { recursive: true }),
    ]);

    const { out, io } = createTestIo(tempDir);
    const code = await runCli(["doctor", "--json"], io);
    assert.equal(code, 1);
    const payload = JSON.parse(out.join("\n"));
    assert.equal(payload.ok, false);
    const designLicense = (payload.data.checks as Array<{ name: string; ok: boolean }>).find(
      (c) => c.name === "design/LICENSE",
    );
    assert.ok(designLicense && designLicense.ok === false);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("super hooks install creates executable pre-push hook, protects custom hooks, and blocks synthetic secrets", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-hooks-"));
  try {
    await execFileAsync("git", ["init", "-b", "main"], { cwd: tempDir });

    // 1. Refuse to overwrite an existing custom hook without --force
    const hookPath = join(tempDir, ".git", "hooks", "pre-push");
    const customScript = "#!/usr/bin/env sh\necho custom-hook\n";
    await mkdir(join(tempDir, ".git", "hooks"), { recursive: true });
    await writeFile(hookPath, customScript, { encoding: "utf8", mode: 0o755 });

    const refusedIo = createTestIo(tempDir);
    const refusedCode = await runCli(["hooks", "install", "--json"], refusedIo.io);
    assert.equal(refusedCode, 1);
    const refusedPayload = JSON.parse(refusedIo.out.join("\n"));
    assert.equal(refusedPayload.ok, false);
    assert.equal(refusedPayload.data.customHookPresent, true);
    assert.equal(await readFile(hookPath, "utf8"), customScript);

    // 2. Overwrite custom hook when --force is passed
    const forcedIo = createTestIo(tempDir);
    const forcedCode = await runCli(["hooks", "install", "--force", "--json"], forcedIo.io);
    assert.equal(forcedCode, 0);
    const forcedPayload = JSON.parse(forcedIo.out.join("\n"));
    assert.equal(forcedPayload.ok, true);
    assert.equal(forcedPayload.data.installed, true);
    await access(hookPath, constants.X_OK);

    // 3. Running installed hook on a clean repo exits 0
    const cliEntry = resolve(import.meta.dirname, "..", "src", "cli.ts");
    await writeFile(join(tempDir, "clean.ts"), "export const ok = true;\n", "utf8");
    const cleanRun = await execFileAsync(hookPath, [], {
      cwd: tempDir,
      env: { ...process.env, SUPER_CLI_BIN: cliEntry },
    });
    assert.match(cleanRun.stdout, /Secret scan passed/);

    // 4. Running installed hook on a repo containing a synthetic secret blocks with exit 1
    const synthetic = ["ghp", "SyntheticHookBlockToken123456"].join("_");
    await writeFile(join(tempDir, "leaked.txt"), `API_KEY=${synthetic}\n`, "utf8");
    await assert.rejects(
      execFileAsync(hookPath, [], {
        cwd: tempDir,
        env: { ...process.env, SUPER_CLI_BIN: cliEntry },
      }),
      (err: unknown) => {
        const e = err as { code?: number };
        return e.code === 1;
      },
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runCli scan flags synthetic secret and redacts output", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-scan-"));
  try {
    const synthetic = ["ghp", "ExampleSecretTokenValue123456"].join("_");
    await writeFile(join(tempDir, "sample.txt"), `TOKEN=${synthetic}\n`, "utf8");

    const { out, io } = createTestIo(tempDir);
    const code = await runCli(["scan", "--json"], io);

    assert.equal(code, 1);
    const payload = JSON.parse(out.join("\n"));
    assert.equal(payload.ok, false);
    assert.equal(payload.data.findings.length, 1);
    assert.equal(payload.data.findings[0].rule, "github-token");
    assert.ok(!JSON.stringify(payload).includes(synthetic));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("invoking src/cli.ts via symlink with --help prints all core commands and exits 0", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-symlink-"));
  try {
    const cliEntry = resolve(import.meta.dirname, "..", "src", "cli.ts");
    const linkPath = join(tempDir, "super");
    await symlink(cliEntry, linkPath);

    const { stdout, stderr } = await execFileAsync(process.execPath, [linkPath, "--help"]);
    assert.equal(stderr, "");
    assert.ok(stdout.trim().length > 0, "Expected non-empty help output via symlink");
    for (const tool of CORE_TOOLS) {
      assert.ok(
        stdout.includes(tool.cliCommand),
        `Expected help output to include CLI command "${tool.cliCommand}"`,
      );
      assert.ok(
        stdout.includes(tool.name),
        `Expected help output to include MCP tool "${tool.name}"`,
      );
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
