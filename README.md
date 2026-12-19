# Projektor

> **AI-native issue tracker, wiki, and agent fleet coordinator on Cloudflare Workers.**

Fork of [TAJD/projektor](https://github.com/TAJD/projektor) running as a three-Worker Alchemy stack (API, Effront/React SSR Web, and a private Core Worker).

## Overview

Projektor unifies project tracking and multi-agent coordination behind one data model and authorization boundary:

- **Issues, boards, and sprints**: status/priority tracking, parent/child hierarchy, cross-issue links, flow metrics, and attachment review targets.
- **Wiki**: nested Markdown pages with full-text search, versioned draft heads, and revision history.
- **MCP + OAuth 2.1**: JSON-RPC 2.0 MCP server at `POST /mcp/<workspaceId>` with RFC 9728/8414 discovery, PKCE, workspace-bound RFC 8707 grants, and scoped API tokens.
- **Fleet coordination**: agent registry, issue leases with per-project WIP limits, path-level file claims with liveness/TTL reclamation, and contention logging.

## Architecture

Three Cloudflare Workers deployed together via Alchemy (`alchemy.run.ts`):

- **API (`src/api`, `workers/api.ts`)**: Hono REST (`/api/*`), MCP (`/mcp/:workspaceId`), OAuth 2.1 provider, and `RateLimiter` Durable Object.
- **Web (`src/web`, `workers/frontend.ts`)**: Effront/React 19 SSR frontend, typed `ServerFn` endpoints, and browser request boundaries.
- **Core (`src/core`, `src/services`, `src/db`, `workers/core.ts`)**: private Worker reached exclusively via native Cloudflare service bindings. Owns domain logic, authorization, D1, business KV, and R2.

## Prerequisites

- [Nix](https://nixos.org/) with flakes enabled (provides the development shell and pinned tooling), or Node.js `24.11.0` + `pnpm@12.4.1` + Vite+ (`vp`).

## Local development

```sh
nix develop
vp install --frozen-lockfile
vp run dev
```

`vp run dev` starts the full local Alchemy stack (API, Web, Core, local D1 with migrations applied, KV, R2, and Durable Objects).

## Verification and CI

```sh
vp run ci            # format, typecheck, lint, and all Vitest projects
vp run test:workers  # native Cloudflare Workers API regression suite only
vp run e2e           # local Alchemy Worker + Playwright browser suite
```

See [AGENTS.md](./AGENTS.md) for contributor conventions, [docs/operations.md](./docs/operations.md) for deployment and migration safety, [docs/upstream-differences.md](./docs/upstream-differences.md) for active fork differences, and [specs/](./specs/) for formal FSL domain specifications.

## Contributing and security

- [CONTRIBUTING.md](./CONTRIBUTING.md) — issues and pull requests.
- [SECURITY.md](./SECURITY.md) — private vulnerability reporting.
- Licensed under [MIT](./LICENSE).
