# Projektor

Private Vite+ application with three Cloudflare Workers in one Alchemy stack:

- `src/api`: external Hono REST, MCP, and OAuth adapters and HTTP response shaping.
- `src/web`: Effront/React SSR application, `ServerFn.make` endpoints, UI, and browser boundaries.
- `workers/core.ts` (`src/core`, `src/services`, `src/db`): private Core Worker owning domain operations, authorization, provisioning, and all D1, business KV, and R2 access.

API and Web call Core exclusively over native Cloudflare service bindings, never through each other's public URLs.

## Commands

Run all tasks inside the Nix shell (`nix develop`) via Vite+ (`vp`), defined in `vite.config.ts`:

- `vp install --frozen-lockfile` — install dependencies (pnpm 12; Node.js 24.11.0 pinned in `.node-version`).
- `vp run ci` — format check, typecheck, typed lint, and all Vitest projects (including native Workers API regressions).
- `vp run check` / `vp run fix` — run or auto-fix formatting, lint, and `tsc --noEmit`.
- `vp run test` / `vp run test:workers` — run all tests or only the native Workers project (`@cloudflare/vitest-plugin`).
- `vp run dev` — start the local Alchemy stack.
- `vp run e2e` — build and run the local Worker/browser Playwright acceptance suite with screenshots.
- `vp run plan` — compare production Alchemy resources (read-only; does not prove build or schema readiness).
- `vp run deploy` — deploy the production stack from `alchemy.run.ts` (requires explicit operator authorization).

Use `vp` for supported operations; do not reintroduce workspace packages, Turbo, Biome, Lefthook, or standalone `vp build`.

## Rules and boundaries

- **Module boundaries**: Use private package imports (`#api`, `#contracts`, `#core`, `#db`, `#services`, `#commands`, `#migrations`, `#tests`), `@/` inside `src/web`, and `projektor/core-client` for runtime consumers. Use explicit `.ts`/`.tsx` extensions on relative imports.
- **Storage and secret isolation**: Neither API nor Web may bind D1; Web has no API binding or OAuth signing secret. API and Core share `OAUTH_KV` for OAuth provider state and grant checks; business KV and R2 belong exclusively to Core. Keep bindings request-local and lazy.
- **Core authorization**: Verify credentials, current workspace membership, credential workspace confinement, and effective project permissions in Core on every call. Never trust caller-supplied user IDs, roles, SQL predicates, or storage capabilities. Return validated public results or safe errors with an occurrence ID across RPC.
- **Test-only isolation**: Keep fixture SQL, request-local test config, and failure injection inside test entrypoints (`src/api/test/fixture-api.ts`) outside production Core exports. Never patch `@cloudflare/vitest-plugin` or globally filter unexpected test errors.
- **Web and UI**: Prefer native navigation, URL-backed tabs, native forms, and TanStack Form with Effect schemas. Keep SSR data canonical. Use Comark (sanitized) for untrusted dynamic Markdown. Keep shadcn Base UI generated components minimal (see [SHADCN.md](./SHADCN.md)).
- **Nullish and lint policy**: Treat `null` and `undefined` as equivalent in application logic; decode explicit `null` vs omitted distinctions at protocol boundaries. Restrict `unicorn/no-null` and `rules/prefer-is-nullish` overrides to single lines naming the external contract.
- **Migrations and production**: Keep applied SQL in `migrations/` immutable. Never deploy, rotate secrets, modify Cloudflare Access, or destroy resources during validation. Keep temporary reports/screenshots under ignored `tmp/`.

## References

- [docs/operations.md](./docs/operations.md) — Worker topology, Alchemy/Pulumi resource ownership, migration safety, production safety, and review gates.
- [docs/upstream-differences.md](./docs/upstream-differences.md) — Active fork differences from `TAJD/projektor`.
- [SHADCN.md](./SHADCN.md) — Generated Base UI component inventory and safe update procedure.
- [specs/](./specs/) — Formal FSL specifications for core domain invariants and state transitions.
