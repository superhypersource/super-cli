import assert from "node:assert/strict";
import test from "node:test";
import { defaultCommandRunner, runBoundedCommand } from "../src/core/forge.ts";
import { renderMissionControlHtml } from "../src/ui/dashboard.ts";

test("defaultCommandRunner disables interactive gh and git prompts by default", async () => {
  const { stdout } = await defaultCommandRunner(
    process.execPath,
    [
      "-e",
      "process.stdout.write(JSON.stringify({ gh: process.env.GH_PROMPT_DISABLED, git: process.env.GIT_TERMINAL_PROMPT }))",
    ],
    process.cwd(),
    { timeoutMs: 2_000 },
  );
  assert.deepEqual(JSON.parse(stdout), { gh: "1", git: "0" });
});

test("runBoundedCommand escalates from SIGTERM to SIGKILL when a child ignores SIGTERM", async () => {
  const started = Date.now();
  await assert.rejects(
    () =>
      runBoundedCommand(
        process.execPath,
        ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        { timeoutMs: 120, killGraceMs: 120 },
      ),
    (err: NodeJS.ErrnoException & { killed?: boolean }) => {
      assert.equal(err.code, "ETIMEDOUT");
      assert.equal(err.killed, true);
      assert.match(err.message, /timed out/i);
      return true;
    },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2_000, `Expected child to be terminated quickly, took ${elapsed}ms`);
});

test("dashboard HTML configures AbortSignal.timeout on /api/run and /api/mcp fetches", () => {
  const html = renderMissionControlHtml(process.cwd());
  const matches = html.match(/AbortSignal\.timeout\(/g) ?? [];
  assert.ok(matches.length >= 2, `Expected at least 2 AbortSignal.timeout usages, found ${matches.length}`);
});
