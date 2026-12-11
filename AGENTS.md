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

Activate the versioned pre-commit hook once per clone:

```bash
git config core.hooksPath .githooks
# or: npm run hooks:install
```

Run the exact checks enforced by CI before pushing:

```bash
npm run lint
npm run format:check
npm run format
npm run secret-check
npm run secret-check:staged
npm run typecheck
node --test tests/*.test.ts
node src/cli.ts --help
node src/cli.ts doctor --json
```
