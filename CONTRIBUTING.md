# Contributing to `super-cli`

Welcome to [`superhypersource/super-cli`](https://github.com/superhypersource/super-cli)! We follow the **Super & Hyper Open-Source Manifesto**.

## Methodology: REA + Craft Anything Clean-Room

Every pull request should follow our three-phase loop:

1. **Research:** Check existing modules in `src/core/` and `AGENTS.md` before adding new abstractions.
2. **Engineer:** Write minimal, strictly typed TypeScript with zero duplicated logic across CLI and MCP.
3. **Audit:** Run all unit tests (`npm test`, which executes `node --test tests/*.test.ts`) and verify zero secrets exist in your diff. When validating cross-repo MCP conformance or multi-repo mesh orchestration against sibling checkouts (`devstack-box`, `hypergit`, `repostitch`), run the opt-in integration suite with `npm run test:integration` (optionally setting `SUPER_MESH_ORG_ROOT=/path/to/workspace`).

## Checklist Before Opening a PR

- [ ] **CLI + MCP Parity:** New features are implemented in `src/core/tools.ts` and work via both `super <cmd>` and MCP `tools/call`.
- [ ] **Tests Pass:** `npm test` (`node --test tests/*.test.ts`) passes cleanly with no skipped tests and no dependency on sibling checkouts.
- [ ] **Cross-Repo Integration (when applicable):** If changing MCP protocol handling or multi-repo orchestration, run `SUPER_MESH_ORG_ROOT=/path/to/workspace npm run test:integration` against live sibling checkouts (fails loudly if required sibling repositories are absent).
- [ ] **Open Design:** Any visual or diagram updates include editable SVG or `.penpot` sources in `/design` (CC-BY-SA 4.0).
- [ ] **Zero Secrets:** No API keys, tokens, credentials, or `.env` files are staged or committed.
- [ ] **Phase 2 Seam Respected:** Runtime/system operations go through `src/core/runtime.ts`.
