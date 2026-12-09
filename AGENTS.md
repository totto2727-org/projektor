# Projektor

## Project

This is one private Vite+ project with three Cloudflare Workers in one Alchemy stack.
`src/api` owns the external REST, MCP and OAuth interfaces on Effect HTTP and the public response contracts.
`src/web` owns the Effect UI application and the Effect HTTP browser request boundary.
The private Core Worker owns shared domain operations, persistent authorization, provisioning and all D1 access.
API and Web call Core directly through native service bindings, never through each other's public URLs.
`src/services` and `src/db` are Core implementation modules, not published packages or adapter capabilities.
`src/db` contains the schema, `migrations/` the maintained SQL migrations, and `src/types` the shared internal types.
Private package imports name application boundaries such as `#api`, `#contracts`, `#core`, `#db`, `#services` and `#commands`.
Web source uses the existing `@/` alias for cross-directory imports within Web.
Test support imports archived migration SQL through `#migrations` and shared test modules through `#tests`.
Do not recreate workspace packages, a separate infra project, Turbo, Biome or Lefthook.

## Commands

Use the Nix default shell and Vite+.
`vp install --frozen-lockfile` installs dependencies.
`.node-version` pins Node.js for Vite+ managed Node mode (`vp env on node`).
In system-first mode, the Nix shell's Node.js takes precedence. Use `vp env exec --node "$(cat .node-version)" node --version` to verify the pinned runtime explicitly.
`packageManager` pins pnpm independently; `package.json` has no `engines` constraints.
`vp run ci` runs formatting, typed lint and every configured test project, including the native Workers API regressions.
`vp run test:workers` selects the native API regression project through the supported `@cloudflare/vitest-plugin`, which supports Vite+'s Vitest 5.
Import Vitest APIs from the official `@effect/vitest` adapter and use `it.effect` or `it.live` for Effect programs where the test/runtime facilities fit. It must resolve to the same Vitest instance as Vite+ and the Workers plugin. Playwright acceptance keeps its own public test API.
Do not patch the plugin, add a second test CLI or filter unexpected test errors.
The screenshot-backed E2E workflow exercises the real Worker application and persistent storage but does not replace every native API regression.
`vp run dev` starts the whole Alchemy stack.
`vp run plan` compares production resources but does not prove a production build or deployment.
`vp run deploy` intentionally deploys the whole Worker stack from `alchemy.run.ts` and requires operator authorization.
`vp run e2e` runs the real local Worker/browser acceptance workflow with screenshots.
The native Cloudflare test plugin uses its public local options directly, without a Wrangler TOML or custom parser.
The native API test Worker has no D1 or file-storage binding, while its private Core test Worker owns the real storage.
`src/api/test/fixture-api.ts` supplies storage setup proxies through the test-only Core entrypoint, not through production RPC operations.
Confine fixture SQL, request-local configuration sessions and failure-injection modes to native test entrypoints and test helpers, outside production Core exports.
Runtime consumers import `projektor/core-client` so the supported Vite dependency optimizer can bundle the public SDK's runtime exports without its deployment providers.
CI uses the shared setup actions and Nix inputs from the Vite+ app template.
The CI workflow checks pull requests and main without deployment credentials.
The separate production deployment workflow runs only after successful CI for a main push in this repository and checks out that CI run's exact commit.
Do not add docs, plugin release or preview-link workflows.
Use `vp` for supported operations, including install, update, tests and task execution; use Bun directly only for an operation Vite+ cannot perform.
The pnpm 12 backend uses its default release-age window and strict verification without release-age exceptions.
Reviewed esbuild/workerd lifecycle permission remains in `pnpm-workspace.yaml`.
The shell, locked Nix inputs, TypeScript 7, compiler preset versions and package-manager version track `template-vite-plus-app` revision `fcbfdb567154ca9264598bb5c6dd50713898184c`.
This Worker application does not publish the template's Bun CLI executable, so CLI packing, npm publication checks and Nix CLI package outputs do not apply.
Alchemy CLI supplies the native Worker host during development and deployment; a standalone root `vp build` lacks that host and is not an application task.
`vp run e2e` builds the actual Worker artifacts with the official acceptance-only host and exercises them locally.

## Implementation

Separate functional behavior from non-functional constraints. Record security, runtime, performance, cost, and maintenance constraints and their enforcement owner in [Non-functional requirements](docs/non-functional-requirements.md). Do not implement infrastructure limits again in feature handlers, or use an HTTP body limit as a substitute for validating persisted fields.
Centralize each application-owned constraint: apply body budgets through shared middleware at the appropriate ingress boundary, and reuse named schemas with explicit units for free text. Decode typed number/date input with its format and range rather than arbitrary extra length checks. Document exceptions and verify them at the boundary.

Prefer framework-native page navigation, URL-backed tabs and native forms.
Define page and form routes in Effect HTTP with concrete Effect schemas and domain authorization.
Keep SSR data canonical and client state limited to drafts, selections and transient feedback.
Use native forms for writes. Use Effect UI hydration only for interactions that need local state.
Resolve native request dependencies only at execution boundaries.
Treat `null` and `undefined` received from the platform, storage, or user input as the same missing value in application logic.
Use `undefined` for an absent field, omit it on the JSON wire, and use `Option` or a named state for a missing whole result. Do not use `null` or an empty object as a sentinel.
Use an explicit operation for clearing a value on a partial update, not a distinction between `null` and omission. Apply SQL `NULL` at the database write boundary when the operation clears a nullable column.
Keep protocol-required representations local to the external boundary. Do not retain nullable defaults for older application clients or use constants, wrappers and re-exports to bypass lint.
Entity retrieval, authorization and mutations execute in Core through concrete, typed domain operations.
Each browser mutation calls its named Core operation, not a public HTTP endpoint, generic dispatcher or remote SQL interface.
Core verifies credentials and resolves current membership, credential confinement and effective project permissions.
Never accept a caller-supplied user ID, role, SQL predicate or storage capability as authorization.
API retains bearer/OAuth protocol and HTTP shaping, while Web retains browser-only request, same-origin, UI and upload-limit boundaries.
Web has no API binding, API_BASE, D1 binding or OAuth signing JWT secret.
API has no D1 binding, including in scheduled handlers, authentication, rate-limit fallbacks and Durable Objects.
The official OAuth provider retains API's dedicated `OAUTH_KV` protocol binding and signing secret.
Core shares that same OAuth KV namespace for current grant authorization and maintenance, while business KV and R2 remain exclusive to Core.
Do not replace the provider's token lifecycle with a custom protocol or expose generic KV operations through production RPC.
Keep native bindings request-local and resolve them lazily rather than capturing an earlier request's environment.
Return validated public success or failure data across RPC, not custom Error instances, stacks, causes or database diagnostics.
Log unexpected diagnostics at their origin and expose only a safe error and occurrence ID.
Stream binary transfers through the same private service binding without JSON or base64 buffering.
Preserve the existing physical storage and rate-limiter namespace identities.
Never introduce direct browser backend fetches, blind mutation retries or upload-size bypasses.
Core reads preserve workspace/project visibility, including authorized archived entity reads.
HTTP, MCP and UI response shaping remain in their external adapters.
Use native HTML and Effect UI Kit controls. Overview and Metrics share server-rendered flow charts and accessible data tables. The cumulative flow diagram stacks raw status counts once, not pre-cumulative values.
Keep project navigation edge-to-edge while normal page content retains desktop/mobile gutters below its border; Wiki owns its inner padding.
Use the theme border token for shell dividers and preserve native full-width Markdown tables with overflow contained by their rendering boundary.
Use Comark for untrusted dynamic Markdown and preserve sanitization at the HTML boundary.
Do not edit README.md without a specific request.
Keep temporary reports and screenshots under ignored `tmp/` or acceptance-output directories.

## Review gates

- Verify the actual API, Web and Core artifacts together with native service bindings and no DB binding at either public adapter.
- Check current membership and project grants inside Core, including credential workspace confinement, revoked grants, archived reads and interactive-human-only operations.
- Test safe expected errors, malformed replies, native transport failures, cancellation and concurrent requests using different bindings.
- Verify browser same-origin rules, cold no-JavaScript rendering and form submission, and desktop/mobile keyboard behavior after hydration.
- Exercise file authorization before bytes, metadata-only HEAD, streaming integrity and cancellation without JSON/base64 transfer.
- Keep failed writes non-destructive, bound D1 statement parameters and cleanup batches, and preserve retry information when storage deletion fails.
- Test delayed UI mutations with edits made while the request is pending, rather than checking only immediate success.
- Keep cron bounded and single-owned, and verify the deployed names, domains, storage IDs and Durable Object identities independently of application tests.
- Do not turn inventory coverage or passing unit tests into a claim of complete security assurance or measured performance improvement.

## Migration safety

Keep applied historical SQL unchanged and preserve every applied migration record.
The installed Alchemy host skips an applied file by name, not by matching its stored hash, so editing history can silently produce different databases.
Populated legacy upgrades through `0035`, `0041`, `0050` and `0060` can encounter generated-slug collisions with already occupied names.
An appended migration cannot repair a database that fails before reaching it.
Before resuming such a legacy upgrade, use an offline restored copy and an explicitly approved old-to-new mapping against the complete workspace namespace.
Preserve page identity, redirect ownership, versions and foreign keys, then replay the unchanged remaining history and verify the result.
Do not automatically rename user content, fabricate ledger entries, replay production migrations or treat fresh empty replay as populated-upgrade proof.
Both local and production D1 resources declare `migrations: './migrations'` and use Alchemy's native migration provider, without an application-owned migration runner or Action.
On first adoption, Alchemy copies and validates Wrangler's `d1_migrations` history into `__alchemy_migrations`, leaving the old table and every original row frozen, not dropped or rewritten.
Subsequent deployments use `__alchemy_migrations`; never resume Wrangler migration writes after this one-way ownership transfer.
Before the first authorized adoption, verify the live database identity, complete history through `0067`, schema and recoverable backup.
The standard provider does not retain the removed custom runner's durable attempt-marker guarantee: inspect live schema and ledger after any failed or ambiguous migration before authorizing another deployment.
Never clear existing recovery evidence, including `__projektor_migration_attempts` if present, merely to make deployment pass.
Legacy upgrades through `0067`, data repair and production restoration still require separate operator authorization and a recoverable backup.
The only reviewed out-of-order gap is the independent `0068_wiki_draft_heads.sql` after incident-applied `0069_attachment_review_status.sql`; other gaps require offline review before deployment.
The versioned Wiki editor requires `0068_wiki_draft_heads.sql` before its first production request.
Local and acceptance fixtures apply it, and production applies it as part of the next authorized deployment before normal Worker updates.
A successful CI run or read-only plan does not prove production schema readiness.

## Production Safety

`workers/api.ts`, `workers/frontend.ts` and `workers/core.ts` declare one Worker each; `alchemy.ts` assembles their resources and `alchemy.run.ts` deploys the stack together.
`worker-environment.ts` owns LocalLayer and ProductionLayer, which aggregate environment-specific settings, adoption and storage/secret bindings, selected once at the composition boundary.
Worker declarations resolve dependencies and dynamic imports only; Web routing and response behavior belong in `src/web/worker.ts`.
API, Frontend and Core declare their `main` in `worker-graph.ts`; Alchemy, the Frontend Vite plugin and browser acceptance consume those same entries rather than duplicating runtime paths.
Frontend and Core default-export their own runtime resource with DeploymentLayer in the same module as its declaration; the stack imports their unprovided named resources so explicit environment Layer overrides still work.
API retains its native HTTP default and Durable Object exports in `src/api/worker.ts`; converting it to an Effect runtime is not required for consistency.
`alchemy.ts` has no runtime default export and must not be used as a Worker main.
The native acceptance API and Core resolve their configured production modules before applying test-only fixture wrappers.
Preserve physical Worker names `projektor` and `projektor-frontend`, the fixed account, storage IDs, API cron and the existing `RATE_LIMITER` / `RateLimiter` binding.
Core has no public domain, route, workers.dev URL or preview URL.
Only Core receives D1, and API's existing cron forwards maintenance to Core without moving the schedule or adding a second trigger.
Preserve the dedicated `OAUTH_KV` binding on API for the official provider and on Core for grant checks and cleanup, using the same existing namespace in both Workers.
All Projektor resources, including existing resources, are managed by Alchemy unless they are owned by the sibling Pulumi infrastructure.
Production declares adopted, retained D1, cache KV, OAuth KV and R2 resources using their existing physical names; never rename or replace them to import them.
Every Worker directly depends on D1's nonstable `migrationsHashes` output through its shared `ENVIRONMENT` binding so migration reconciliation precedes normal updates even when Core is unchanged; the stable `databaseId` output does not provide this ordering.
Check adoption plans and observed D1 read replication and R2 CORS, lifecycle, domains, storage class and public-access settings before first apply because omitted provider properties can converge to defaults.
The production R2 declaration preserves the observed private bucket and its existing seven-day incomplete-multipart-upload abort rule.
Do not replay the historical unbound WorkspaceHub migration.
Production inherits the existing JWT_SECRET through a standard Cloudflare `inherit` binding when no local value is supplied.
Only initial secret creation needs JWT_SECRET through Alchemy's standard redacted configuration; explicitly supplying a value updates it.
If the Worker has no existing secret, supply the initial value once; do not silently generate a replacement.
Cloudflare authentication selects the deployment account, without a custom fixed-account rejection or Access-confirmation flag.
Pulumi-owned Access policies and shared infrastructure remain outside this stack and unchanged; do not introduce dual ownership.
Worker runtime capture must never resolve deployment secrets or register local storage.
Development uses local Alchemy state; production uses Alchemy's official encrypted Cloudflare state store so state survives ephemeral CI runners.
The deployment workflow serializes production deployments and uses the available organization `CLOUDFLARE_API_TOKEN` secret with the configured account, without injecting JWT_SECRET on every run.
The main deployment passes Alchemy's standard `--yes` flag; Alchemy may bootstrap or upgrade its own state-store infrastructure, separate from the application's retained storage and Pulumi-owned Access policies.
Switching from local production state does not upload or migrate the local files automatically: retain those files as operator recovery evidence, and the first remote-state deployment uses the existing explicit adoption policy and fixed Worker identities.
No deployment state or credential values belong in GitHub artifacts, caches or the repository.
Do not deploy, rotate secrets, modify Access or destroy resources during validation.

### Resource ownership

| Resources                                                                        | Owner and declaration                                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| API, Frontend, private Core Workers                                              | Alchemy `workers/`, with retained physical identities                                                                     |
| Worker custom domains, cron, service bindings, RateLimiter Durable Object        | Alchemy Worker properties and bindings, preserving the existing Worker and class identity                                 |
| D1 `projektor`, KV `projektor` and `projektor-oauth`, R2 `projektor-files`       | Alchemy `ProductionLayer`, standard adoption and retention                                                                |
| API `JWT_SECRET`                                                                 | Alchemy Worker binding, standard `inherit` for an existing value or explicit redacted initial configuration               |
| Encrypted deployment state Worker and its storage                                | Alchemy's official Cloudflare state-store stack                                                                           |
| Projektor Access application and its shared policies, identity provider and zone | Pulumi `../../infra/cloudflare/src/access-application.ts`, `access-policy.ts`, `identity-provider.ts`, `shared-assets.ts` |
| Projektor GitHub repository, ruleset and vulnerability alerts                    | Pulumi `../../infra/github/src/totto2727-org.ts` and `repository.ts`                                                      |

Cloudflare does not return an existing Worker secret's plaintext, so importing its value into declarative configuration is technically impossible without separately supplying it.
Standard secret inheritance still manages the binding without exporting or rotating that value.
Resource adoption is performed by an authorized apply, not by registration, tests or a read-only plan.

## Fork Record

Upstream: https://github.com/TAJD/projektor
Fork: https://github.com/totto2727-org/projektor
Immutable fork point: `ab122cbea1bae7efce8abe2345ce07375b9dcd13`.
Upstream comparison revision: the immutable fork point above.
The fork replaces Astro/Preact with official Effect UI SSR and hydration, native forms, and sanitized dynamic Comark rendering.
Effect HTTP serves Web and API routes. Schema-defined API operations expose an HttpApi client and MCP uses the official Effect stateless transport.
The Alchemy Cloudflare provider is fixed at beta.85 because it applies the existing pending `0068` migration when `0069` is already recorded. The original SQL filenames and physical storage identities stay unchanged.
The native Worker regression tests check that the API and Web boundaries do not import storage implementations or retired application frameworks.
Comment writes take their target only from the REST path. REST, MCP and Core share the comment text contract and count Unicode code points; browser forms trim before validation.
My Issues uses one cross-project table with no extra project column, excludes completed/cancelled work, and prioritizes review, progress, todo and backlog before urgency and latest updates.
Canonical SSR pagination and workspace-scoped links are preserved.
Application styles share navigation spacing, divider colors and Markdown overflow between pages. Native SVG charts use theme tokens and share raw-count stacking across Overview and Metrics.
Groups retains its page heading and access explanation; Comark code blocks use readable GitHub light/dark palettes selected by the existing theme preference.
The fork adds shared internal retrieval and domain commands behind a private Core Worker. REST, MCP and Web remain external adapters.
Native Core service bindings replace the former direct Web/API D1 access to centralize persistent policy and storage ownership.
Each Worker has a dedicated default-export runtime entrypoint because Alchemy bundles the configured module's default, independently of the named resources declared by the stack.
Worker declarations share dedicated modules under `workers/`, environment Layers are separate, and the stack assembly no longer doubles as Frontend's runtime entrypoint.
All three Worker entry paths are centralized in `worker-graph.ts`, including acceptance's native API/Core wrappers and the application's Frontend Vite plugin.
Native Wiki forms save, discard and publish drafts with durable per-user/page revision checks in D1. Stale requests cannot replace a newer draft or publication.
Legacy unversioned REST and MCP draft writes retain last-write-wins behavior but advance the same heads, invalidating stale versioned browser writes.
This architecture does not imply a performance improvement.
Deployment uses one source-owned Alchemy stack instead of example-repository deployment artifacts or operator Wrangler commands.
Production deployment is a separate workflow gated on successful main-push CI, with the tested revision, production environment and serialized deployments preserved.
Production storage is declared as standard adopted, retained Alchemy D1/KV/R2 resources rather than external binding literals.
The native D1 provider adopts Wrangler history into its own ledger and applies pending unchanged SQL, including the reviewed `0068` gap, with no custom migration runner or Action.
Each Worker directly depends on the native D1 output rather than relying on an unchanged Core to gate updates.
The sole ownership exception is infrastructure already managed by Pulumi, including Access and GitHub configuration.
The deployment customization preserves the public storage boundaries independently of the runtime changes.
Deployment uses standard Alchemy configuration without custom confirmation flags, preflight gates or secret-value validation.
Environment differences are provided through aggregate Effect Layers rather than leaf-level local/production branches, and runtime request handling stays outside Worker declarations.
JWT secrets remain Cloudflare-owned across normal deployments through standard binding inheritance, without reading their values or storing them in project state.
The project is consolidated into one root package and Vite+ toolchain instead of private workspace packages.
`.node-version` pins Node.js 24.11.0 for Vite+ managed mode instead of declaring Node/pnpm compatibility ranges through `engines`; the existing pnpm `packageManager` pin remains unchanged.
Vite+ owns all task entry points without Just, formatting/lint settings match the Vite+ app template, and tests use standard isolated projects rather than a runtime-plugin mode branch or test-runner alias shim.
Scope Vitest projects with source directory globs instead of file lists or test exclusions.
Keep native Worker tests under `src/api/test` and `tests/native-workers`, and keep API tests that require Node under `src/api/test-node`.
The root Vite+ config uses `@totto2727/gitignore-patterns` filesystem snapshots for formatting and lint exclusions; the frontend acceptance config inherits those settings, while the standalone build-only API config needs no check settings.
TypeScript inherits the template's strictest and node-ts presets, with Vite's bundled module resolution, Worker runtime types and aliases.
Use explicit TypeScript extensions in relative imports and private package subpaths.
The compiler checks those paths without emitting files, so the root configuration allows TypeScript import extensions and leaves path rewriting to the bundler.
Use directory-level TypeScript `include` globs for maintained `.ts` files rather than listing individual files.
The existing application/SDK contracts retain three explicit compatibility settings: exact optional properties, indexed-property syntax and unchecked index access are not additionally tightened in this toolchain migration; standard strict checking and the other preset checks remain enabled.
Parameter properties are expanded to ordinary declarations and assignments for the template's erasable-syntax setting without changing their runtime values or error protocol.
PR #5's compatible mature dependency updates and range policy are applied here without merging its obsolete Bun/Turbo/eight-package/docs topology; exact template versions and Alchemy's exact paired peer contracts remain intentional.
The old Workers pool is replaced with the maintained Vitest plugin, and immediate command rejections are awaited inside the affected MCP adapters instead of suppressing unhandled errors.
Test failures and unhandled rejections are not globally filtered by domain error kind.
The documentation app and docs directory are intentionally removed at the user's request.
<!-- TODO: Orca lacks CIMD, so DCR is temporary.
Once Orca supports CIMD, restore the pre-fix fork record or revert the original DCR change commit bae1f501aa93b678148968b16c09738470a7d4fe. -->

Projektor offers rate-limited dynamic OAuth registration for public clients with one HTTP loopback IP redirect URI, alongside Client ID Metadata Documents.
Maintain this compact divergence record alongside behavior/configuration changes.
Use `git diff ab122cbea1bae7efce8abe2345ce07375b9dcd13 -- src migrations workers worker-environment.ts worker-graph.ts alchemy.ts alchemy.run.ts vite.config.ts package.json .github` when reviewing fork changes.
