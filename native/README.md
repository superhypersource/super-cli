# Phase 2: Rust Native Modules (`native/`)

`super-cli` ships Day 1 in modular TypeScript so contributors and agents can iterate rapidly with zero toolchain friction.

## Planned Phase 2 Bridge

In Phase 2, compute-intensive and system-level operations (fast repository indexing, parallel AST/secret scanning, and cryptographic verification) will move to Rust native crates compiled via `napi-rs` (or a dedicated binary worker) behind the `RuntimeBackend` interface in `../src/core/runtime.ts`.

### Contract Rules

1. `src/core/runtime.ts` owns the fallback chain:
   - Try loading the native Rust module (`phase2-rust`) if present.
   - Fall back seamlessly to the Phase 1 pure TypeScript backend (`phase1-ts`).
2. Both backends MUST return identical deterministic schemas so CLI and MCP consumers never observe behavioral drift.
