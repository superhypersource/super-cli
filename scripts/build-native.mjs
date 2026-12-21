import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, "..");
const nativeDir = join(repoRoot, "native");

const profile = process.argv.includes("--debug") ? "debug" : "release";
const cargoArgs = profile === "release" ? ["build", "--release"] : ["build"];

execFileSync("cargo", cargoArgs, {
  cwd: nativeDir,
  stdio: "inherit",
});

const libFilename =
  process.platform === "win32"
    ? "super_cli_native.dll"
    : process.platform === "darwin"
      ? "libsuper_cli_native.dylib"
      : "libsuper_cli_native.so";

const builtPath = join(nativeDir, "target", profile, libFilename);
const targetNodePath = join(nativeDir, "super_cli_native.node");

if (!existsSync(builtPath)) {
  throw new Error(`Expected compiled Rust library at ${builtPath}, but it was not found.`);
}

copyFileSync(builtPath, targetNodePath);
console.log(`Built native addon: ${targetNodePath}`);
