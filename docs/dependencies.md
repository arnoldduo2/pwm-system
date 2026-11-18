# Dependencies

Every dependency is free and open source, pinned to an exact version, and listed here with its licence and
why it is needed. Versions match the sibling repos (`vision-os-desktop`, `claude-model-bridge`) so the
projects behave alike. The runtime is Node 24.22.1; SQLite comes from the built-in `node:sqlite` module, so
there is no native database dependency.

## Runtime (bundled into `plugin/server/brain.mjs`)

| Package | Version | Licence | Why |
| --- | --- | --- | --- |
| `@modelcontextprotocol/server` | 2.4.0 | MIT | MCP server and stdio transport |
| `zod` | 4.6.7 | MIT | Tool input schemas and fixture validation |

## Development only

| Package | Version | Licence | Why |
| --- | --- | --- | --- |
| `typescript` | 6.0.3 | Apache-2.0 | Type checking |
| `vitest` | 5.1.0 | MIT | Tests |
| `esbuild` | 0.28.2 | MIT | Bundles the server into one file |
| `eslint` | 10.14.0 | MIT | Linting |
| `@eslint/js` | 10.0.1 | MIT | ESLint base rules |
| `typescript-eslint` | 8.72.2 | MIT | Strict type-checked lint rules |
| `prettier` | 3.10.0 | MIT | Formatting |
| `@types/node` | 24.19.2 | MIT | Node type definitions |

Licences are as published by each package; re-check when a version changes.
