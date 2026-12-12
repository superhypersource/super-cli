import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, constants, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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

test("runCli catches tool errors cleanly without uncaught exceptions", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const { out, err, io } = createTestIo(repoRoot);
  const code = await runCli(["scan", "--path", "/nonexistent-super-cli-dir-xyz"], io);

  assert.equal(code, 1);
  assert.equal(out.length, 0);
  assert.ok(err.some((line) => line.startsWith("Error:")));

  const jsonRun = createTestIo(repoRoot);
  const jsonCode = await runCli(
    ["scan", "--path", "/nonexistent-super-cli-dir-xyz", "--json"],
    jsonRun.io,
  );
  assert.equal(jsonCode, 1);
  const payload = JSON.parse(jsonRun.out.join("\n")) as { ok: boolean; error: string };
  assert.equal(payload.ok, false);
  assert.ok(payload.error.length > 0);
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

test("runCli doctor default terminal output prints itemized checks and remediation hints on failure", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-doctor-fail-"));
  try {
    await writeFile(join(tempDir, "LICENSE"), "MIT\n", "utf8");

    const { out, err, io } = createTestIo(tempDir);
    const code = await runCli(["doctor"], io);
    const output = out.join("\n");

    assert.equal(code, 1);
    assert.equal(err.length, 0);
    assert.match(output, /Doctor: 1\/5 Manifesto checks passed/);
    assert.match(output, /\[PASS\] LICENSE \(present\)/);
    assert.match(output, /\[FAIL\] AGENTS\.md \(missing\)/);
    assert.match(output, /\[FAIL\] \.gitignore \(missing\)/);
    assert.match(output, /\[FAIL\] design \(missing\)/);
    assert.match(output, /\[FAIL\] design\/LICENSE \(missing\)/);
    assert.match(output, /Fix: .*AGENTS\.md/);
    assert.match(output, /Fix: .*\.gitignore/);
    assert.match(output, /Fix: .*design\//);
    assert.match(output, /Fix: .*design\/LICENSE/);
    assert.doesNotMatch(output, /Fix: .*open-source LICENSE/);

    const jsonRun = createTestIo(tempDir);
    const jsonCode = await runCli(["doctor", "--json"], jsonRun.io);
    assert.equal(jsonCode, 1);
    const payload = JSON.parse(jsonRun.out.join("\n"));
    const licenseCheck = payload.data.checks.find((c: { name: string }) => c.name === "LICENSE");
    const agentsCheck = payload.data.checks.find((c: { name: string }) => c.name === "AGENTS.md");
    assert.equal(licenseCheck.remediation, undefined);
    assert.equal(typeof agentsCheck.remediation, "string");
    assert.ok(agentsCheck.remediation.length > 0);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runCli doctor default terminal output omits remediation hints when healthy", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const { out, err, io } = createTestIo(repoRoot);
  const code = await runCli(["doctor"], io);
  const output = out.join("\n");

  assert.equal(code, 0);
  assert.equal(err.length, 0);
  assert.match(output, /Doctor: 5\/5 Manifesto checks passed/);
  assert.match(output, /\[PASS\] AGENTS\.md \(present\)/);
  assert.match(output, /\[PASS\] LICENSE \(present\)/);
  assert.match(output, /\[PASS\] \.gitignore \(present\)/);
  assert.match(output, /\[PASS\] design \(present\)/);
  assert.match(output, /\[PASS\] design\/LICENSE \(present\)/);
  assert.doesNotMatch(output, /\[FAIL\]/);
  assert.doesNotMatch(output, /Fix:/);
});

test("runCli scan default terminal output prints redacted findings on failure and stays clean on pass", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-scan-human-"));
  try {
    await writeFile(join(tempDir, "clean.txt"), "hello world\n", "utf8");
    const cleanRun = createTestIo(tempDir);
    const cleanCode = await runCli(["scan"], cleanRun.io);
    const cleanOutput = cleanRun.out.join("\n");

    assert.equal(cleanCode, 0);
    assert.match(cleanOutput, /Secret scan passed/);
    assert.doesNotMatch(cleanOutput, /\[FINDING\]/);
    assert.doesNotMatch(cleanOutput, /Fix:/);

    const synthetic = ["ghp", "ExampleSecretTokenValue123456"].join("_");
    await writeFile(join(tempDir, "sample.txt"), `TOKEN=${synthetic}\n`, "utf8");

    const failRun = createTestIo(tempDir);
    const failCode = await runCli(["scan"], failRun.io);
    const failOutput = failRun.out.join("\n");

    assert.equal(failCode, 1);
    assert.match(failOutput, /Secret scan flagged 1 finding\(s\)/);
    assert.match(failOutput, /\[FINDING\] sample\.txt:1 \[github-token\] ghp_\.\.\.3456/);
    assert.match(failOutput, /Fix:/);
    assert.ok(!failOutput.includes(synthetic));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runCli mesh default terminal output prints node readiness and nextActions when present", async () => {
  const orgRoot = await mkdtemp(join(tmpdir(), "super-cli-mesh-human-"));
  try {
    const cliDir = join(orgRoot, "super-cli");
    await mkdir(join(cliDir, "src", "mcp"), { recursive: true });
    await mkdir(join(cliDir, "design"), { recursive: true });
    await writeFile(join(cliDir, "src", "mcp", "server.ts"), "// mcp\n", "utf8");
    await writeFile(join(cliDir, "AGENTS.md"), "# agents\n", "utf8");
    await writeFile(join(cliDir, "LICENSE"), "MIT\n", "utf8");
    await writeFile(join(cliDir, ".gitignore"), "node_modules/\n", "utf8");

    const incompleteDir = join(orgRoot, "hypergit");
    await mkdir(incompleteDir, { recursive: true });

    const { out, io } = createTestIo(orgRoot);
    const code = await runCli(["mesh"], io);
    const output = out.join("\n");

    assert.equal(code, 1);
    assert.match(output, /Neural Mesh \[multi-node\]/);
    assert.match(output, /\[READY\] super-cli — MCP: ready, Manifesto: ready/);
    assert.match(output, /\[WARN\] hypergit — MCP: missing, Manifesto: incomplete/);
    assert.match(output, /Next actions:/);
    assert.match(output, /- hypergit: add MCP\/bridge entry \+ add missing AGENTS\.md\/LICENSE\/\.gitignore\/design/);

    const cleanStandalone = createTestIo(cliDir);
    const standaloneCode = await runCli(["mesh", "--path", cliDir], cleanStandalone.io);
    const standaloneOutput = cleanStandalone.out.join("\n");

    assert.equal(standaloneCode, 0);
    assert.match(standaloneOutput, /\[READY\] super-cli — MCP: ready, Manifesto: ready/);
    assert.doesNotMatch(standaloneOutput, /Next actions:/);
  } finally {
    await rm(orgRoot, { recursive: true, force: true });
  }
});

test("runCli verify default terminal output renders doctor, secret scan, and mesh sections", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-verify-human-"));
  try {
    const synthetic = ["ghp", "VerifySecretTokenValue987654"].join("_");
    await writeFile(join(tempDir, "AGENTS.md"), "# agents\n", "utf8");
    await writeFile(join(tempDir, "leak.txt"), `SECRET=${synthetic}\n`, "utf8");

    const { out, io } = createTestIo(tempDir);
    const code = await runCli(["verify"], io);
    const output = out.join("\n");

    assert.equal(code, 1);
    assert.match(output, /Verify FAILED:/);
    assert.match(output, /^Doctor:$/m);
    assert.match(output, /\[PASS\] AGENTS\.md \(present\)/);
    assert.match(output, /\[FAIL\] LICENSE \(missing\)/);
    assert.match(output, /^Secret Scan:$/m);
    assert.match(output, /\[FINDING\] leak\.txt:1 \[github-token\] ghp_\.\.\.7654/);
    assert.ok(!output.includes(synthetic));
    assert.match(output, /^Neural Mesh:$/m);
    assert.match(output, /Next actions:/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runCli status default terminal output preserves single-line summary", async () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const { out, io } = createTestIo(repoRoot);
  const code = await runCli(["status"], io);

  assert.equal(code, 0);
  assert.equal(out.length, 1);
  assert.match(out[0], /^super-cli v/);
  assert.ok(!out[0].includes("\n"));
});
