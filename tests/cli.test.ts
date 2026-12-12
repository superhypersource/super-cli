import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { parseCliArgs, runCli } from "../src/cli.ts";
import { createRuntimeBackend } from "../src/core/runtime.ts";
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
  assert.equal(payload.data.backend, createRuntimeBackend().id);
});

test("runCli doctor passes on super-cli repo", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const { out, io } = createTestIo(repoRoot);
  const code = await runCli(["doctor", "--json"], io);

  assert.equal(code, 0);
  const payload = JSON.parse(out.join("\n"));
  assert.equal(payload.ok, true);
  assert.equal(payload.data.healthy, true);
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
