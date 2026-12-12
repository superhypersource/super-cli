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

test("scanSecrets passes on clean files with no findings", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-scan-clean-"));
  try {
    await writeFile(join(tempDir, "a.ts"), "export const a = 1;\nexport const b = 2;\n", "utf8");
    await writeFile(join(tempDir, "b.md"), "# Clean docs\nNothing sensitive here.\n", "utf8");

    const report = await createRuntimeBackend().scanSecrets(tempDir);
    assert.equal(report.targetDir, tempDir);
    assert.equal(report.backend, "phase1-ts");
    assert.equal(report.filesScanned, 2);
    assert.equal(report.passed, true);
    assert.deepEqual(report.findings, []);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("scanSecrets detects all five SECRET_RULES patterns with redacted previews", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-scan-rules-"));
  try {
    const cases = [
      {
        file: "01-github.txt",
        rule: "github-token",
        token: ["ghp", "ExampleSecretTokenValue123456"].join("_"),
      },
      {
        file: "02-aws.txt",
        rule: "aws-access-key",
        token: ["AKIA", "1234567890ABCDEF"].join(""),
      },
      {
        file: "03-key.txt",
        rule: "private-key-header",
        token: ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
      },
      {
        file: "04-google.txt",
        rule: "google-api-key",
        token: ["AIza", "SyAbCdEfGhIjKlMnOpQrStUvWxYz0123456"].join(""),
      },
      {
        file: "05-bearer.txt",
        rule: "generic-bearer-secret",
        token: ["sk", "1234567890abcdefghijklmnop"].join("-"),
      },
    ];

    for (const item of cases) {
      await writeFile(join(tempDir, item.file), `line1\nvalue=${item.token}\nline3\n`, "utf8");
    }

    const report = await createRuntimeBackend().scanSecrets(tempDir);
    assert.equal(report.passed, false);
    assert.equal(report.filesScanned, cases.length);
    assert.equal(report.findings.length, cases.length);

    for (const item of cases) {
      const finding = report.findings.find((f) => f.file === item.file);
      assert.ok(finding, `Expected finding for ${item.file}`);
      assert.equal(finding.rule, item.rule);
      assert.equal(finding.line, 2);
      assert.equal(finding.preview, `${item.token.slice(0, 4)}...${item.token.slice(-4)}`);
      assert.ok(!finding.preview.includes(item.token));
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("scanSecrets preserves 1-based line numbers for LF and CRLF files", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-scan-eol-"));
  try {
    const awsKey = ["AKIA", "0000111122223333"].join("");
    await writeFile(join(tempDir, "lf.txt"), ["one", "two", `key=${awsKey}`, "four"].join("\n"), "utf8");
    await writeFile(
      join(tempDir, "crlf.txt"),
      ["one", "two", "three", `key=${awsKey}`, "five"].join("\r\n"),
      "utf8",
    );

    const report = await createRuntimeBackend().scanSecrets(tempDir);
    assert.equal(report.passed, false);
    assert.equal(report.findings.length, 2);

    const lfFinding = report.findings.find((f) => f.file === "lf.txt");
    const crlfFinding = report.findings.find((f) => f.file === "crlf.txt");
    assert.equal(lfFinding?.line, 3);
    assert.equal(lfFinding?.rule, "aws-access-key");
    assert.equal(crlfFinding?.line, 4);
    assert.equal(crlfFinding?.rule, "aws-access-key");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("scanSecrets reports all matches in order for multi-secret files", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-scan-multi-"));
  try {
    const ghToken = ["ghp", "MultiSecretTokenValue12345678"].join("_");
    const awsKey = ["AKIA", "AAAABBBBCCCCDDDD"].join("");
    const googleKey = ["AIza", "Sy0123456789abcdefghijkLMNOPQRSTuvw"].join("");
    const content = [
      "header",
      `first=${ghToken}`,
      `combo=${awsKey} ${googleKey}`,
      "footer",
    ].join("\n");
    await writeFile(join(tempDir, "multi.txt"), content, "utf8");

    const report = await createRuntimeBackend().scanSecrets(tempDir);
    assert.equal(report.passed, false);
    assert.equal(report.filesScanned, 1);
    assert.deepEqual(
      report.findings.map((f) => ({ file: f.file, line: f.line, rule: f.rule })),
      [
        { file: "multi.txt", line: 2, rule: "github-token" },
        { file: "multi.txt", line: 3, rule: "aws-access-key" },
        { file: "multi.txt", line: 3, rule: "google-api-key" },
      ],
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("scanSecrets flags .env files without secret tokens and skips .env.example and binary files", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-scan-env-"));
  try {
    const awsKey = ["AKIA", "9999888877776666"].join("");
    await writeFile(join(tempDir, ".env"), "APP_ENV=development\n", "utf8");
    await writeFile(join(tempDir, ".env.local"), "", "utf8");
    await writeFile(join(tempDir, ".env.example"), "APP_ENV=example\n", "utf8");
    await writeFile(join(tempDir, "binary.dat"), `prefix\u0000${awsKey}\n`, "utf8");

    const report = await createRuntimeBackend().scanSecrets(tempDir);
    assert.equal(report.passed, false);
    assert.equal(report.filesScanned, 4);

    const flaggedFiles = report.findings.map((f) => f.file).sort();
    assert.deepEqual(flaggedFiles, [".env", ".env.local"]);
    for (const finding of report.findings) {
      assert.equal(finding.rule, "dotenv-file");
      assert.equal(finding.line, 1);
      assert.equal(finding.preview, ".env file present");
    }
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
