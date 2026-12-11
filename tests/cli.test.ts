import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { parseCliArgs, runCli } from "../src/cli.ts";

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

test("parseCliArgs supports --flag=value syntax for value flags", () => {
  const parsed = parseCliArgs([
    "forge",
    "--path=/tmp/org-root",
    "--port=4321",
    "--sector=healthcare",
    "--query=pos=billing",
    "--brand=CarePlus",
    "--out=/tmp/out-dir",
    "--json",
  ]);
  assert.equal(parsed.command, "forge");
  assert.equal(parsed.path, "/tmp/org-root");
  assert.equal(parsed.port, 4321);
  assert.equal(parsed.sector, "healthcare");
  assert.equal(parsed.query, "pos=billing");
  assert.equal(parsed.brand, "CarePlus");
  assert.equal(parsed.out, "/tmp/out-dir");
  assert.equal(parsed.json, true);

  assert.throws(() => parseCliArgs(["ui", "--port=99999"]), /valid TCP port/);
  assert.throws(() => parseCliArgs(["scan", "--path="]), /requires a directory path value/);
});

test("runCli doctor --path=<valid> succeeds with exit code 0", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const { out, err, io } = createTestIo(tmpdir());
  const code = await runCli(["doctor", `--path=${repoRoot}`, "--json"], io);

  assert.equal(code, 0);
  assert.equal(err.length, 0);
  const payload = JSON.parse(out.join("\n"));
  assert.equal(payload.ok, true);
  assert.equal(payload.data.healthy, true);
});

test("runCli catches tool execution errors cleanly without stack traces", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");

  const scanPlain = createTestIo(repoRoot);
  const scanCode = await runCli(["scan", "--path=/nonexistent/path/does-not-exist"], scanPlain.io);
  assert.equal(scanCode, 1);
  assert.equal(scanPlain.out.length, 0);
  assert.match(scanPlain.err.join("\n"), /Directory not found/);
  assert.ok(!scanPlain.err.join("\n").includes("at "));

  const scanJson = createTestIo(repoRoot);
  const scanJsonCode = await runCli(["scan", "--path", "/nonexistent/path/does-not-exist", "--json"], scanJson.io);
  assert.equal(scanJsonCode, 1);
  const scanJsonPayload = JSON.parse(scanJson.out.join("\n"));
  assert.equal(scanJsonPayload.ok, false);
  assert.match(scanJsonPayload.error, /Directory not found/);

  const forgeInvalid = createTestIo(repoRoot);
  const forgeCode = await runCli(["forge", "--sector", "invalid"], forgeInvalid.io);
  assert.equal(forgeCode, 1);
  assert.match(forgeInvalid.err.join("\n"), /Unknown sector "invalid"/);
  assert.ok(!forgeInvalid.err.join("\n").includes("at "));
});

