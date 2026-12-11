import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { parseCliArgs, runCli } from "../src/cli.ts";
import { createRuntimeBackend } from "../src/core/runtime.ts";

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

test("scanSecrets returns deterministic findings across concurrent directory traversal", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-concurrent-"));
  try {
    const ghToken = ["ghp", "DeterministicTokenValue123456"].join("_");
    const awsKey = ["AKIA", "0123456789ABCDEF"].join("");
    const bearer = ["sk", "ExampleBearerSecretToken123456"].join("-");

    // Create skipped directories containing synthetic secrets that must be ignored
    for (const skipped of [".git", "node_modules", "dist", "target", "coverage"]) {
      const skippedDir = join(tempDir, skipped);
      await mkdir(skippedDir, { recursive: true });
      await writeFile(join(skippedDir, "ignored.txt"), `TOKEN=${ghToken}\n`, "utf8");
    }

    // Create many sibling and nested directories to exercise the concurrent worker pool
    const expectedFilesScanned = 30;
    for (let i = 0; i < 10; i += 1) {
      const dirA = join(tempDir, `dir-${String(i).padStart(2, "0")}`);
      const dirB = join(dirA, "nested");
      await mkdir(dirB, { recursive: true });
      await writeFile(join(dirA, "clean.txt"), "nothing sensitive here\n", "utf8");
      await writeFile(join(dirB, "clean-nested.txt"), "still clean\n", "utf8");
      if (i === 2) {
        // Multiple rules on the same line (written in reverse SECRET_RULES order) + another line
        await writeFile(
          join(dirB, "multi.txt"),
          `clean line\n${bearer} ${awsKey} ${ghToken}\nsecond=${awsKey}\n`,
          "utf8",
        );
      } else if (i === 7) {
        await writeFile(join(dirA, "alpha.txt"), `KEY=${ghToken}\n`, "utf8");
      } else {
        await writeFile(join(dirA, "extra.txt"), `ok-${i}\n`, "utf8");
      }
    }

    const backend = createRuntimeBackend();
    const first = await backend.scanSecrets(tempDir);

    assert.equal(first.backend, "phase1-ts");
    assert.equal(first.filesScanned, expectedFilesScanned);
    assert.equal(first.passed, false);
    assert.deepEqual(
      first.findings.map((f) => ({ file: f.file, line: f.line, rule: f.rule })),
      [
        { file: "dir-02/nested/multi.txt", line: 2, rule: "github-token" },
        { file: "dir-02/nested/multi.txt", line: 2, rule: "aws-access-key" },
        { file: "dir-02/nested/multi.txt", line: 2, rule: "generic-bearer-secret" },
        { file: "dir-02/nested/multi.txt", line: 3, rule: "aws-access-key" },
        { file: "dir-07/alpha.txt", line: 1, rule: "github-token" },
      ],
    );

    // Ensure no raw secrets leak into the report
    const serialized = JSON.stringify(first);
    assert.ok(!serialized.includes(ghToken));
    assert.ok(!serialized.includes(awsKey));
    assert.ok(!serialized.includes(bearer));

    // Repeated runs must produce identical deterministic output
    for (let run = 0; run < 5; run += 1) {
      const next = await backend.scanSecrets(tempDir);
      assert.deepEqual(next, first);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("scanSecrets evaluates .env filename rule before reading and ignores .env.example", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-dotenv-"));
  const rootEnv = join(tempDir, ".env");
  try {
    const nestedDir = join(tempDir, "sub");
    await mkdir(nestedDir, { recursive: true });
    const nestedEnv = join(nestedDir, ".env.local");
    const exampleEnv = join(tempDir, ".env.example");

    await writeFile(rootEnv, "SECRET=placeholder\n", "utf8");
    await writeFile(nestedEnv, "API_URL=http://localhost\n", "utf8");
    await writeFile(exampleEnv, "EXAMPLE_KEY=replace-me\n", "utf8");

    if (process.platform !== "win32") {
      // Make .env unreadable to prove it is flagged by filename before opening/reading
      await chmod(rootEnv, 0o000);
    }

    const backend = createRuntimeBackend();
    const report = await backend.scanSecrets(tempDir);

    assert.equal(report.filesScanned, 3);
    assert.equal(report.passed, false);
    assert.deepEqual(report.findings, [
      { file: ".env", line: 1, rule: "dotenv-file", preview: ".env file present" },
      { file: "sub/.env.local", line: 1, rule: "dotenv-file", preview: ".env file present" },
    ]);
  } finally {
    if (process.platform !== "win32") {
      await chmod(rootEnv, 0o644).catch(() => {});
    }
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("scanSecrets skips binary files with null bytes and unreadable files without throwing", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-binary-"));
  const unreadablePath = join(tempDir, "unreadable.txt");
  try {
    const synthetic = ["ghp", "BinarySkippedSecretToken123456"].join("_");
    const binaryPayload = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]),
      Buffer.from(`TOKEN=${synthetic}\n`, "utf8"),
    ]);

    await writeFile(join(tempDir, "image.bin"), binaryPayload);
    await writeFile(unreadablePath, `TOKEN=${synthetic}\n`, "utf8");
    await writeFile(join(tempDir, "clean.txt"), "hello world\n", "utf8");

    const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
    const canTestUnreadable = process.platform !== "win32" && !isRoot;
    if (canTestUnreadable) {
      await chmod(unreadablePath, 0o000);
    } else {
      await writeFile(unreadablePath, "clean fallback\n", "utf8");
    }

    const backend = createRuntimeBackend();
    const report = await backend.scanSecrets(tempDir);

    assert.equal(report.filesScanned, 3);
    assert.equal(report.passed, true);
    assert.deepEqual(report.findings, []);
  } finally {
    if (process.platform !== "win32") {
      await chmod(unreadablePath, 0o644).catch(() => {});
    }
    await rm(tempDir, { recursive: true, force: true });
  }
});
