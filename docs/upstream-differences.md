# Upstream Differences

- **Upstream**: <https://github.com/TAJD/projektor>
- **Fork**: <https://github.com/totto2727-org/projektor>
- **Immutable fork point / comparison revision**: `ab122cbea1bae7efce8abe2345ce07375b9dcd13`

Inspect fork divergence with:

```sh
git diff ab122cbea1bae7efce8abe2345ce07375b9dcd13 -- \
  src migrations workers worker-environment.ts worker-graph.ts \
  alchemy.ts alchemy.run.ts vite.config.ts package.json .github
```

## Retained differences

### 1. Three-Worker Alchemy architecture and private Core boundary

- **Purpose**: Isolate persistent storage (D1, business KV, R2) and domain authorization behind a private Core Worker rather than giving public HTTP/UI Workers direct database access.
- **Affected areas**: `workers/{api,frontend,core}.ts`, `worker-graph.ts`, `worker-environment.ts`, `alchemy.ts`, `alchemy.run.ts`, `src/core/`, `src/api/`, `src/web/`.
- **Operational impact**: API and Web communicate with Core strictly over native Cloudflare service bindings. Core has no public domain, route, or `workers.dev` URL. Deployment is owned by one Alchemy stack (`alchemy.run.ts`) with remote encrypted Cloudflare state and a main-push CI-gated workflow (`.github/workflows/deploy.yml`), replacing upstream's Wrangler / example-repo deployment flow.

### 2. Effront / React SSR Web frontend

- **Purpose**: Replace upstream's Astro/Preact frontend with Effront 0.4 (`@effront/alchemy`, `@effront/core`), React 19 (with React Compiler), TanStack Form + Effect schemas, shadcn Base UI components, Recharts flow charts, and sanitized Comark Markdown rendering.
- **Affected areas**: `src/web/`, `components.json`, `SHADCN.md`, `migrations/0068_wiki_draft_heads.sql`.
- **Operational impact**: Browser mutations execute through typed `ServerFn.make` endpoints calling named Core operations. The Wiki editor serializes autosave/discard/publish with durable per-user/page draft heads in D1 (`0068_wiki_draft_heads.sql`); legacy unversioned REST/MCP writes retain last-write-wins behavior while advancing the same heads. My Issues renders one cross-project open-issues table excluding done/cancelled work, ordered by review -> in-progress -> todo -> backlog, then priority, then latest update.

### 3. Single root Vite+ package and Nix toolchain

- **Purpose**: Consolidate upstream's multi-package Bun/Turbo/Biome/Lefthook monorepo into one root package managed by Nix, Vite+ (`vp`), pnpm 12, TypeScript 7, `@totto2727/oxlint`, and `@cloudflare/vitest-plugin`.
- **Affected areas**: `package.json`, `vite.config.ts`, `tsconfig.json`, `flake.nix`, `.node-version`, `.github/workflows/ci.yml`, `tests/`.
- **Operational impact**: All formatting, linting, typechecking, and test projects run through `vp run ci`. Private `#*` package imports replace workspace packages. Upstream's `apps/docs` documentation site is removed.

### 4. Temporary OAuth Dynamic Client Registration (DCR) for loopback clients

- **Purpose**: Support MCP clients that do not yet implement Client ID Metadata Documents (CIMD).
- **Affected areas**: `src/api/routes/oauth.ts`, `src/api/oauth/`.
- **Operational impact**: Offers rate-limited dynamic OAuth registration for public clients with one HTTP loopback IP redirect URI alongside CIMD.

<!-- TODO: Orca lacks CIMD, so DCR is temporary.
Once Orca supports CIMD, remove this section and revert commit bae1f501aa93b678148968b16c09738470a7d4fe. -->
