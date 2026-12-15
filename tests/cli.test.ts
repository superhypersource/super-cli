import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { formatHelpText, parseCliArgs, runCli } from "../src/cli.ts";
import { DEFAULT_UI_PORT, loadProjectConfig, resolveUiPort } from "../src/core/config.ts";
import { createRuntimeBackend } from "../src/core/runtime.ts";
import { CORE_TOOLS, executeCoreTool } from "../src/core/tools.ts";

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
    assert.match(output, /Doctor: 1\/4 Manifesto checks passed/);
    assert.match(output, /\[PASS\] LICENSE \(present\)/);
    assert.match(output, /\[FAIL\] AGENTS\.md \(missing\)/);
    assert.match(output, /\[FAIL\] \.gitignore \(missing\)/);
    assert.match(output, /\[FAIL\] design \(missing\)/);
    assert.match(output, /Fix: .*AGENTS\.md/);
    assert.match(output, /Fix: .*\.gitignore/);
    assert.match(output, /Fix: .*design\//);
    assert.doesNotMatch(output, /Fix: .*LICENSE/);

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
  assert.match(output, /Doctor: 4\/4 Manifesto checks passed/);
  assert.match(output, /\[PASS\] AGENTS\.md \(present\)/);
  assert.match(output, /\[PASS\] LICENSE \(present\)/);
  assert.match(output, /\[PASS\] \.gitignore \(present\)/);
  assert.match(output, /\[PASS\] design \(present\)/);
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

test("parseCliArgs parses init flags and formatHelpText documents init, --dry-run, and --force", () => {
  const parsed = parseCliArgs(["init", "--dry-run", "--force", "--path", "./starter"]);
  assert.equal(parsed.command, "init");
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.force, true);
  assert.equal(parsed.path, "./starter");

  const help = formatHelpText();
  assert.match(help, /\binit\b/);
  assert.match(help, /\bsuper_init\b/);
  assert.match(help, /--dry-run/);
  assert.match(help, /--force/);
});

test("runCli init --dry-run previews planned files without writing to disk", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-init-dry-"));
  try {
    const jsonRun = createTestIo(tempDir);
    const jsonCode = await runCli(["init", "--dry-run", "--json"], jsonRun.io);
    assert.equal(jsonCode, 0);
    assert.equal(jsonRun.err.length, 0);

    const payload = JSON.parse(jsonRun.out.join("\n")) as {
      ok: boolean;
      summary: string;
      data: {
        dryRun: boolean;
        planned: string[];
        created: string[];
        skipped: string[];
      };
    };
    assert.equal(payload.ok, true);
    assert.equal(payload.data.dryRun, true);
    assert.deepEqual(payload.data.planned, [
      "AGENTS.md",
      "LICENSE",
      ".gitignore",
      "design/",
      "super.json",
    ]);
    assert.deepEqual(payload.data.created, []);
    assert.deepEqual(payload.data.skipped, []);

    const humanRun = createTestIo(tempDir);
    const humanCode = await runCli(["init", "--dry-run"], humanRun.io);
    assert.equal(humanCode, 0);
    const humanOutput = humanRun.out.join("\n");
    assert.match(humanOutput, /Init \[dry-run\]: 5 planned, 0 skipped/);
    assert.match(humanOutput, /\[PLANNED\] AGENTS\.md \(would create\)/);
    assert.match(humanOutput, /\[PLANNED\] super\.json \(would create\)/);

    const files = await readdir(tempDir);
    assert.deepEqual(files, [], "Dry-run must write nothing to disk");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runCli init scaffolds Manifesto files and starter super.json, passes doctor and scan, and respects --force", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-init-run-"));
  try {
    // 1. Initial scaffold
    const firstRun = createTestIo(tempDir);
    const firstCode = await runCli(["init"], firstRun.io);
    assert.equal(firstCode, 0);
    assert.equal(firstRun.err.length, 0);
    const firstOut = firstRun.out.join("\n");
    assert.match(firstOut, /Init: 5 created, 0 skipped/);
    assert.match(firstOut, /\[CREATED\] AGENTS\.md/);
    assert.match(firstOut, /\[CREATED\] super\.json/);

    const gitignore = await readFile(join(tempDir, ".gitignore"), "utf8");
    assert.ok(gitignore.includes("super.local.json"), "Starter .gitignore must ignore super.local.json");

    // 2. Subsequent doctor --json reports healthy: true and scan passes
    const doctorRun = createTestIo(tempDir);
    const doctorCode = await runCli(["doctor", "--json"], doctorRun.io);
    assert.equal(doctorCode, 0);
    const doctorPayload = JSON.parse(doctorRun.out.join("\n")) as {
      ok: boolean;
      data: { healthy: boolean };
    };
    assert.equal(doctorPayload.ok, true);
    assert.equal(doctorPayload.data.healthy, true);

    const scanRun = createTestIo(tempDir);
    const scanCode = await runCli(["scan", "--json"], scanRun.io);
    assert.equal(scanCode, 0);
    const scanPayload = JSON.parse(scanRun.out.join("\n")) as {
      ok: boolean;
      data: { passed: boolean; findings: unknown[] };
    };
    assert.equal(scanPayload.ok, true);
    assert.equal(scanPayload.data.passed, true);
    assert.deepEqual(scanPayload.data.findings, []);

    // 3. Re-running init preserves existing files
    await writeFile(join(tempDir, "AGENTS.md"), "# Custom Agents\n", "utf8");
    const secondRun = createTestIo(tempDir);
    const secondCode = await runCli(["init", "--json"], secondRun.io);
    assert.equal(secondCode, 0);
    const secondPayload = JSON.parse(secondRun.out.join("\n")) as {
      ok: boolean;
      data: { created: string[]; skipped: string[]; overwritten: string[] };
    };
    assert.deepEqual(secondPayload.data.created, []);
    assert.deepEqual(secondPayload.data.overwritten, []);
    assert.equal(secondPayload.data.skipped.length, 5);
    assert.equal(await readFile(join(tempDir, "AGENTS.md"), "utf8"), "# Custom Agents\n");

    // 4. Running with --force overwrites existing files
    const forceRun = createTestIo(tempDir);
    const forceCode = await runCli(["init", "--force", "--json"], forceRun.io);
    assert.equal(forceCode, 0);
    const forcePayload = JSON.parse(forceRun.out.join("\n")) as {
      ok: boolean;
      data: { overwritten: string[]; skipped: string[] };
    };
    assert.ok(forcePayload.data.overwritten.includes("AGENTS.md"));
    assert.ok(forcePayload.data.overwritten.includes("super.json"));
    assert.ok(forcePayload.data.skipped.includes("design/"));
    assert.notEqual(await readFile(join(tempDir, "AGENTS.md"), "utf8"), "# Custom Agents\n");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("super_init blocks directory traversal and symlink escapes without writing files", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "super-cli-init-sec-"));
  try {
    const workspace = join(tempRoot, "workspace");
    const outside = join(tempRoot, "outside");
    await mkdir(workspace, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "target.md"), "keep-me\n", "utf8");

    const ctx = {
      cwd: workspace,
      backend: createRuntimeBackend(),
    };

    const traversalRes = await executeCoreTool("super_init", { path: "../outside" }, ctx);
    assert.equal(traversalRes.ok, false);
    assert.match(traversalRes.summary, /Validation error/i);
    await assert.rejects(() => access(join(outside, "super.json")));

    // Symlink at AGENTS.md pointing outside workspace must be blocked before any file is created
    await symlink(join(outside, "target.md"), join(workspace, "AGENTS.md"));
    const symlinkRes = await executeCoreTool("super_init", { force: true }, ctx);
    assert.equal(symlinkRes.ok, false);
    assert.match(symlinkRes.summary, /Validation error/i);
    assert.equal(await readFile(join(outside, "target.md"), "utf8"), "keep-me\n");
    await assert.rejects(() => access(join(workspace, "super.json")));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("super.json and super.local.json discovery and precedence work across forge, mesh, and ui", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "super-cli-config-"));
  try {
    const repoDir = join(tempRoot, "my-repo");
    const subDir = join(repoDir, "packages", "web");
    await mkdir(join(repoDir, ".git"), { recursive: true });
    await mkdir(join(repoDir, "design"), { recursive: true });
    await mkdir(join(repoDir, "src", "mcp"), { recursive: true });
    await mkdir(subDir, { recursive: true });
    await Promise.all([
      writeFile(join(repoDir, "AGENTS.md"), "# agents\n", "utf8"),
      writeFile(join(repoDir, "LICENSE"), "MIT\n", "utf8"),
      writeFile(join(repoDir, ".gitignore"), "super.local.json\n", "utf8"),
      writeFile(join(repoDir, "src", "mcp", "server.ts"), "export {};\n", "utf8"),
    ]);

    // Write project super.json at repo root
    await writeFile(
      join(repoDir, "super.json"),
      JSON.stringify({
        ui: { port: 4242 },
        forge: {
          sector: "healthcare",
          brand: "ProjectCare",
          query: "clinic scheduler",
          out: "forged-default",
          execute: false,
        },
        mesh: {
          strict: false,
          probe: false,
        },
      }),
      "utf8",
    );

    // Write personal super.local.json overriding brand and ui.port
    await writeFile(
      join(repoDir, "super.local.json"),
      JSON.stringify({
        ui: { port: 4343 },
        forge: {
          brand: "LocalCare",
        },
      }),
      "utf8",
    );

    // Discovery from nested subdirectory finds repo root super.json + super.local.json
    const loaded = await loadProjectConfig(subDir);
    assert.equal(loaded.sources.length, 2);
    assert.equal(loaded.config.ui?.port, 4343);
    assert.equal(loaded.config.forge?.sector, "healthcare");
    assert.equal(loaded.config.forge?.brand, "LocalCare");
    assert.equal(loaded.config.forge?.query, "clinic scheduler");
    assert.equal(resolveUiPort(undefined, loaded.config), 4343);
    assert.equal(resolveUiPort(5000, loaded.config), 5000);
    assert.equal(resolveUiPort(undefined, {}), DEFAULT_UI_PORT);

    // Running `super forge --json` applies super.json + super.local.json defaults
    const defaultForge = createTestIo(repoDir);
    const defaultForgeCode = await runCli(["forge", "--json"], defaultForge.io);
    assert.equal(defaultForgeCode, 0);
    const defaultForgePayload = JSON.parse(defaultForge.out.join("\n")) as {
      ok: boolean;
      data: {
        sector: { id: string };
        brandName: string;
        stages: {
          discoverAndFork: { searchCommand: string };
          containerize: { outputDir: string };
        };
      };
    };
    assert.equal(defaultForgePayload.ok, true);
    assert.equal(defaultForgePayload.data.sector.id, "healthcare");
    assert.equal(defaultForgePayload.data.brandName, "LocalCare");
    assert.ok(defaultForgePayload.data.stages.discoverAndFork.searchCommand.includes("clinic scheduler"));
    assert.equal(defaultForgePayload.data.stages.containerize.outputDir, join(repoDir, "forged-default"));

    // Explicit CLI flags override super.local.json and super.json
    const overrideForge = createTestIo(repoDir);
    const overrideForgeCode = await runCli(
      ["forge", "--sector", "coaching", "--brand", "FlagAcademy", "--out", "flag-out", "--json"],
      overrideForge.io,
    );
    assert.equal(overrideForgeCode, 0);
    const overridePayload = JSON.parse(overrideForge.out.join("\n")) as {
      ok: boolean;
      data: {
        sector: { id: string };
        brandName: string;
        stages: { containerize: { outputDir: string } };
      };
    };
    assert.equal(overridePayload.ok, true);
    assert.equal(overridePayload.data.sector.id, "coaching");
    assert.equal(overridePayload.data.brandName, "FlagAcademy");
    assert.equal(overridePayload.data.stages.containerize.outputDir, join(repoDir, "flag-out"));

    // Mesh config strict: true in super.local.json fails standalone checkout
    await writeFile(
      join(repoDir, "super.local.json"),
      JSON.stringify({ mesh: { strict: true } }),
      "utf8",
    );
    const strictMesh = createTestIo(repoDir);
    const strictMeshCode = await runCli(["mesh", "--json"], strictMesh.io);
    assert.equal(strictMeshCode, 1);
    const strictMeshPayload = JSON.parse(strictMesh.out.join("\n")) as {
      ok: boolean;
      data: { strict: boolean };
    };
    assert.equal(strictMeshPayload.ok, false);
    assert.equal(strictMeshPayload.data.strict, true);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("config loader rejects malformed JSON and invalid config values with errors naming the file path", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "super-cli-bad-config-"));
  try {
    const configPath = join(tempDir, "super.json");

    // 1. Malformed JSON
    await writeFile(configPath, "{ broken json", "utf8");
    await assert.rejects(
      () => loadProjectConfig(tempDir),
      (err: Error) => err.message.includes(configPath) && /Invalid JSON/.test(err.message),
    );

    // 2. Out-of-range TCP port fails cleanly on `super ui`
    await writeFile(configPath, JSON.stringify({ ui: { port: 70000 } }), "utf8");
    const uiRun = createTestIo(tempDir);
    const uiCode = await runCli(["ui"], uiRun.io);
    assert.equal(uiCode, 1);
    assert.ok(uiRun.err.some((line) => line.includes(configPath) && line.includes("ui.port")));

    // 3. Unknown forge sector fails cleanly on `super forge`
    await writeFile(configPath, JSON.stringify({ forge: { sector: "unknown-sector" } }), "utf8");
    const forgeRun = createTestIo(tempDir);
    const forgeCode = await runCli(["forge", "--json"], forgeRun.io);
    assert.equal(forgeCode, 1);
    const forgeErr = JSON.parse(forgeRun.out.join("\n")) as { ok: boolean; error: string };
    assert.equal(forgeErr.ok, false);
    assert.ok(forgeErr.error.includes(configPath));
    assert.match(forgeErr.error, /forge\.sector/);

    // 4. Unknown top-level key
    await writeFile(configPath, JSON.stringify({ unknownKey: true }), "utf8");
    await assert.rejects(
      () => loadProjectConfig(tempDir),
      (err: Error) => err.message.includes(configPath) && err.message.includes("unknownKey"),
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
