<div align="center">

<img src="./design/architecture.svg" alt="super-cli CLI + MCP architecture" width="640" />

# `super-cli`

[![Mission Control](https://img.shields.io/badge/Mission_Control-GitHub_Pages-10B981?style=flat-square&logo=github)](https://superhypersource.github.io/super-cli/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22D3EE?style=flat-square)](./LICENSE)
[![Design: CC-BY-SA 4.0](https://img.shields.io/badge/Design-CC--BY--SA_4.0-F59E0B?style=flat-square)](./design/README.md)

**Live Mission Control & MCP Inspector:** https://superhypersource.github.io/super-cli/

**Flagship CLI + MCP-first developer tool from [`superhypersource`](https://github.com/superhypersource).**

Modular Day-1 TypeScript core · Native MCP `stdio` server · Mission Control Web UI · Phase 2 Rust native module seam

<img src="./design/mission-control-preview.png" alt="Super CLI — Mission Control & MCP Inspector Stitch Preview" width="900" />

</div>

---

## Highlights

- **CLI + MCP Parity:** Every core capability is exposed both as a terminal command and as an MCP tool over `stdio`.
- **Day-1 Velocity:** Zero-overhead modular TypeScript running natively on modern Node (`>=22.18.0` / `26.x`).
- **Phase 2 Rust Ready:** Clean runtime adapter seam in `src/core/runtime.ts` and `native/README.md` for drop-in `napi-rs` Rust acceleration.
- **Clean-Room Crafted:** Built with `opencode` + **REA (Research → Engineer → Audit)** + **Craft Anything** methodology.

## Quickstart

```bash
# Install globally (or run directly via npx / local node)
npm install -g @superhypersource/super-cli
super --help

# Or run from a local checkout
node src/cli.ts --help

# Core diagnostics, secret scanning, and multi-repo commands (human or --json)
super status
super doctor --json
super scan
super mesh
super verify
super forge --sector retail

# Start the MCP stdio server
super mcp

# Launch the local Mission Control & MCP Inspector Web UI
super ui

# Run test suite
npm test
```

## Project Layout

```text
super-cli/
├── AGENTS.md           # Agent instructions & architectural invariants
├── CONTRIBUTING.md     # REA clean-room workflow & contribution rules
├── LICENSE             # MIT (code) + CC-BY-SA 4.0 note (/design)
├── design/             # Open-design SVG / Penpot assets (CC-BY-SA 4.0)
├── native/             # Phase 2 Rust native module specification
├── src/
│   ├── cli.ts          # CLI entrypoint (global `super` bin + direct execution)
│   ├── types.ts        # Shared CLI, MCP, and runtime types
│   ├── core/
│   │   ├── forge.ts    # 4-stage SuperProduct Factory pipeline
│   │   ├── runtime.ts  # Phase 1 TS runtime + Phase 2 Rust bridge seam
│   │   └── tools.ts    # Canonical registry of all 6 capabilities (CLI + MCP + UI parity)
│   ├── mcp/
│   │   └── server.ts   # Clean-room MCP stdio JSON-RPC 2.0 server
│   └── ui/
│       ├── dashboard.ts # Stitch-designed Mission Control & MCP Inspector HTML
│       └── server.ts    # Local HTTP server for Mission Control & MCP API
└── tests/
    ├── cli.test.ts     # CLI command, flag, and symlink execution tests
    ├── forge.test.ts   # SuperProduct Factory & verify pipeline tests
    ├── mcp.test.ts     # MCP protocol & tool execution tests
    └── ui.test.ts      # Mission Control UI parity & API endpoint tests
```

## License

- Source code: [MIT](./LICENSE)
- Design assets (`/design`): [CC-BY-SA 4.0](./design/README.md)

## MCP Stdio Contract

`super-cli`, `devstack-box`, and `hypergit` share one zero-dependency MCP stdio contract:

- **Protocol version:** `2025-03-26` advertised in `initialize`.
- **Framing & ordering:** Newline-delimited JSON-RPC 2.0 over `stdin`/`stdout`, processed sequentially with `for await (const line of rl)` so replies never arrive out of order. Diagnostics go strictly to `stderr`.
- **Validation & standard methods:** Invalid JSON returns `-32700`, non-object or non-`2.0` frames return `-32600`, notifications without `id` return `null` (no stdout frame), `ping` returns `{}`, and unknown methods return `-32601`.
- **Pure handler:** `src/mcp/server.ts` exports `handleMcpMessage` for direct `node --test` conformance testing with zero runtime npm dependencies.
