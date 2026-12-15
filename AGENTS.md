# AGENTS.md — `superhypersource/super-cli`

Instructions for AI coding agents and human contributors working in `super-cli`.

## Architecture & Invariants

1. **CLI + MCP Parity:**
   - All domain logic lives in `src/core/`.
   - Never duplicate business logic between `src/cli.ts` and `src/mcp/server.ts`. Every new capability must be registered once in `src/core/tools.ts` and exposed to both the CLI and MCP surfaces.
2. **Erasable TypeScript (Zero-Build Day-1 Execution):**
   - Keep TypeScript syntax compatible with Node's native type stripping (`import type`, no `enum`, no parameter properties, explicit `.ts` relative imports).
   - Keep `src/mcp/server.ts` cleanly decoupled from stdout logging—**never** write non-JSON-RPC text to `stdout` in MCP mode; use `stderr` for diagnostics.
3. **Phase 2 Rust Native Seam:**
   - All performance-critical or OS-level primitives must pass through the `RuntimeBackend` interface in `src/core/runtime.ts`.
   - Do not scatter native bindings across CLI or MCP handlers.
4. **Zero Secrets:**
   - Never commit `.env` files, tokens, private keys, or personal machine paths.
   - Always run a secret scan before committing or pushing.
5. **Open Design (`/design`):**
   - Visual assets live in `design/` as SVG or `.penpot` files under **CC-BY-SA 4.0**.

## Verification Commands

```bash
npm run typecheck
npm test
npm run doctor
npm run scan
node src/cli.ts --help
node src/cli.ts doctor --json
node ../hypergit/dist-cli/cli/hypergit.js secret-check --repo .
```

### Unit Tests vs. Cross-Repo Integration Tests

- **`npm test`** (`node --test tests/*.test.ts`): Hermetic unit and single-repo test suite. Must pass with zero failures and zero skipped tests in both isolated CI checkouts and multi-repo local workspaces without reading or spawning sibling repositories outside `super-cli`.
- **`npm run test:integration`** (`node --test tests/integration/*.test.ts`): Opt-in cross-repo integration suite that runs live MCP 2025-03-26 conformance and multi-repo `super_mesh` / `super_mesh_run` checks against sibling checkouts (`devstack-box`, `hypergit`, `repostitch`). Set `SUPER_MESH_ORG_ROOT=/path/to/workspace` to target an explicit workspace root (defaults to `..` only when run through `npm run test:integration`); missing sibling repositories fail loudly instead of silently skipping.

