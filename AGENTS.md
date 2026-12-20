# Projektor

Private Vite+ application with three Cloudflare Workers in one Alchemy stack:

- `src/api`: external Effect HTTP (`@totto2727/effect-http`) REST, stateless MCP, and OAuth 2.1 adapters and response shaping.
- `src/web`: Effect UI SSR and hydration application, native forms, and the Effect HTTP browser request boundary.
- `workers/core.ts` (`src/core`, `src/services`, `src/db`): private Core Worker owning domain operations, authorization, provisioning, and all D1 (Reylo-checked SQL), business KV, and R2 access.

API and Web call Core exclusively over native Cloudflare service bindings, never through each other's public URLs.

## Commands

Run all tasks inside the Nix shell (`nix develop`) via Vite+ (`vp`), defined in `vite.config.ts`:

- `vp install --frozen-lockfile` — install dependencies (`pnpm@12.26.0`; Node.js `24.23.0` pinned in `.node-version`).
- `vp run ci` — format check, Reylo-backed typecheck, typed lint, and all Vitest projects (including native Workers API regressions).
- `vp run check` / `vp run fix` — run or auto-fix formatting, typed lint, and `typecheck`.
- `vp run db:prepare` — replay migrations and regenerate Reylo SQL declarations before typechecking or running tests.
- `vp run test` / `vp run test:workers` — run all tests or only the native Workers project (`@cloudflare/vitest-plugin`). Import Vitest APIs from `@effect/vitest` (`it.effect` / `it.live`).
- `vp run dev` — start the local Alchemy stack.
- `vp run e2e` — build and run the local Worker/browser Playwright acceptance suite with screenshots.
- `vp run plan` — compare production Alchemy resources (read-only; does not prove build or schema readiness).
- `vp run deploy` — deploy the production stack from `alchemy.run.ts` (requires explicit operator authorization).

Use `vp` for supported operations; do not reintroduce workspace packages, Turbo, Biome, Lefthook, or standalone `vp build`.

## Rules and boundaries

- **Module boundaries**: Use private package imports (`#api`, `#contracts`, `#core`, `#db`, `#services`, `#commands`, `#migrations`, `#tests`), `@/` inside `src/web`, and `projektor/core-client` for runtime consumers. Use explicit `.ts` extensions on relative imports.
- **Storage and secret isolation**: Neither API nor Web may bind D1; Web has no API binding or OAuth signing secret. API and Core share `OAUTH_KV` for OAuth provider state and grant checks; business KV and R2 belong exclusively to Core. Keep bindings request-local and lazy.
- **Core authorization**: Verify credentials, current workspace membership, credential workspace confinement, and effective project permissions in Core on every call. Never trust caller-supplied user IDs, roles, SQL predicates, or storage capabilities. Return validated public results or safe errors with an occurrence ID across RPC.
- **Test-only isolation**: Keep fixture SQL, request-local test config, and failure injection inside test entrypoints (`src/api/test/fixture-api.ts`) outside production Core exports. Never patch `@cloudflare/vitest-plugin` or globally filter unexpected test errors.
- **Web and UI**: Prefer native page navigation, URL-backed tabs, native forms, and Effect HTTP routes with concrete Effect schemas. Keep SSR data canonical; use Effect UI hydration only where local state is needed. Use Comark (sanitized) for untrusted dynamic Markdown.
- **Nullish and non-functional policy**: Treat `null` and `undefined` as equivalent missing values in application logic; use `undefined` / `Option` and keep SQL `NULL` or protocol-required representations at external boundaries. Centralize non-functional budgets and record ownership in [docs/non-functional-requirements.md](./docs/non-functional-requirements.md).
- **Migrations and production**: Keep applied SQL in `migrations/` immutable. Never deploy, rotate secrets, modify Cloudflare Access, or destroy resources during validation. Keep temporary reports/screenshots under ignored `tmp/`.

## References

- [docs/non-functional-requirements.md](./docs/non-functional-requirements.md) — Security, resource, performance, cost, and operational constraints and enforcement ownership.
- [docs/operations.md](./docs/operations.md) — Worker topology, Alchemy/Pulumi resource ownership, migration safety, production safety, and review gates.
- [docs/upstream-differences.md](./docs/upstream-differences.md) — Active fork differences from `TAJD/projektor`.
