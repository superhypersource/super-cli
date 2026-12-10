# Contributing to `super-cli`

Welcome to [`superhypersource/super-cli`](https://github.com/superhypersource/super-cli)! We follow the **Super & Hyper Open-Source Manifesto**.

## Methodology: REA + Craft Anything Clean-Room

Every pull request should follow our three-phase loop:

1. **Research:** Check existing modules in `src/core/` and `AGENTS.md` before adding new abstractions.
2. **Engineer:** Write minimal, strictly typed TypeScript with zero duplicated logic across CLI and MCP.
3. **Audit:** Run all tests (`node --test tests/*.test.ts`) and verify zero secrets exist in your diff.

## Checklist Before Opening a PR

- [ ] **CLI + MCP Parity:** New features are implemented in `src/core/tools.ts` and work via both `super <cmd>` and MCP `tools/call`.
- [ ] **Tests Pass:** `node --test tests/*.test.ts` passes cleanly with no skipped tests.
- [ ] **Open Design:** Any visual or diagram updates include editable SVG or `.penpot` sources in `/design` (CC-BY-SA 4.0).
- [ ] **Zero Secrets:** No API keys, tokens, credentials, or `.env` files are staged or committed.
- [ ] **Phase 2 Seam Respected:** Runtime/system operations go through `src/core/runtime.ts`.
