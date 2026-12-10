<div align="center">

<img src="./design/architecture.svg" alt="super-cli CLI + MCP architecture" width="640" />

# `super-cli`

**Flagship CLI + MCP-first developer tool from [`superhypersource`](https://github.com/superhypersource).**

Modular Day-1 TypeScript core · Native MCP `stdio` server · Phase 2 Rust native module seam

</div>

---

## Highlights

- **CLI + MCP Parity:** Every core capability is exposed both as a terminal command and as an MCP tool over `stdio`.
- **Day-1 Velocity:** Zero-overhead modular TypeScript running natively on modern Node (`>=22.18.0` / `26.x`).
- **Phase 2 Rust Ready:** Clean runtime adapter seam in `src/core/runtime.ts` and `native/README.md` for drop-in `napi-rs` Rust acceleration.
- **Clean-Room Crafted:** Built with `opencode` + **REA (Research → Engineer → Audit)** + **Craft Anything** methodology.

## Quickstart

```powershell
# Inspect CLI help
node src/cli.ts --help

# Run system & workspace diagnostics (human or JSON)
node src/cli.ts status
node src/cli.ts doctor --json

# Start the MCP stdio server
node src/cli.ts mcp

# Run test suite
node --test tests/*.test.ts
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
│   ├── cli.ts          # CLI entrypoint
│   ├── types.ts        # Shared CLI, MCP, and runtime types
│   ├── core/
│   │   ├── runtime.ts  # Phase 1 TS runtime + Phase 2 Rust bridge seam
│   │   └── tools.ts    # Shared capabilities (CLI + MCP parity)
│   └── mcp/
│       └── server.ts   # Clean-room MCP stdio JSON-RPC 2.0 server
└── tests/
    ├── cli.test.ts     # CLI command & output tests
    └── mcp.test.ts     # MCP protocol & tool execution tests
```

## License

- Source code: [MIT](./LICENSE)
- Design assets (`/design`): [CC-BY-SA 4.0](./design/README.md)
