# Operations, Production Safety, and Migrations

## Worker topology and stack assembly

- `workers/api.ts`, `workers/frontend.ts`, and `workers/core.ts` declare one Cloudflare Worker each; `alchemy.ts` assembles their resources and `alchemy.run.ts` deploys the stack together.
- `worker-environment.ts` owns `LocalLayer` and `ProductionLayer`, selected once at the composition boundary.
- `worker-graph.ts` centralizes all three Worker `main` entry paths for Alchemy, the Frontend Vite plugin, and browser acceptance tests.
- Worker declarations resolve dependencies and dynamic imports only; Web routing and response behavior belong in `src/web/worker.ts`. `alchemy.ts` has no runtime default export and must not be used as a Worker `main`.
- Frontend and Core default-export their runtime resource with `DeploymentLayer` while exposing unprovided named resources for environment Layer overrides. API retains its native HTTP default and `RateLimiter` Durable Object exports in `src/api/worker.ts`.
- The native acceptance API and Core resolve their configured production modules before applying test-only fixture wrappers.

## Resource ownership

| Resources                                                                  | Owner and declaration                                                                                             |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| API, Frontend, private Core Workers                                        | Alchemy `workers/`, preserving physical identities (`projektor`, `projektor-frontend`)                            |
| Custom domains, cron, service bindings, `RATE_LIMITER` / `RateLimiter` DO  | Alchemy Worker properties and bindings                                                                            |
| D1 `projektor`, KV `projektor` and `projektor-oauth`, R2 `projektor-files` | Alchemy `ProductionLayer` (adopted, retained resources)                                                           |
| API `JWT_SECRET`                                                           | Alchemy Worker binding (`inherit` for existing value; explicit redacted value only for initial creation/rotation) |
| Encrypted deployment state Worker and storage                              | Alchemy official Cloudflare state-store stack                                                                     |
| Cloudflare Access application, policies, identity provider, zone           | Pulumi (`infra/cloudflare/src/{access-application,access-policy,identity-provider,shared-assets}.ts`)             |
| GitHub repository, ruleset, vulnerability alerts                           | Pulumi (`infra/github/src/{totto2727-org,repository}.ts`)                                                         |

## Production safety

- **Identity preservation**: Preserve physical Worker names `projektor` and `projektor-frontend`, storage IDs, API cron, and the `RATE_LIMITER` / `RateLimiter` binding. Never rename or replace adopted storage resources to import them.
- **Private Core**: Core has no public domain, route, `workers.dev` URL, or preview URL. Only Core binds D1, business KV, and R2. API's cron forwards maintenance to Core without adding a second trigger.
- **OAuth KV**: Preserve the shared `OAUTH_KV` namespace binding on both API (official OAuth provider) and Core (grant checks and cleanup). Do not replace the provider's token lifecycle or expose generic KV RPCs.
- **Migration ordering**: Every Worker depends directly on D1's non-stable `migrationsHashes` output through `ENVIRONMENT` so migration reconciliation precedes Worker updates even when Core is unchanged.
- **Adopted defaults**: Before first apply on adopted resources, verify observed D1 read replication and R2 CORS, lifecycle, domains, storage class, and public-access settings; the production R2 declaration preserves the private bucket and its 7-day incomplete-multipart-upload abort rule. Do not replay the historical unbound `WorkspaceHub` migration.
- **Secrets and state**: Production inherits existing `JWT_SECRET` via Cloudflare `inherit` binding without exporting or silently rotating it. Never resolve deployment secrets or register local storage during Worker runtime capture. Never commit deployment state or credentials or upload them to CI artifacts.
- **Pulumi boundary**: Do not introduce dual ownership over Pulumi-managed Access policies or GitHub settings.
- **Deployment workflow**: `.github/workflows/deploy.yml` runs only after successful `main`-push CI, checks out the tested commit, serializes deployments, and uses the organization `CLOUDFLARE_API_TOKEN` secret with Alchemy's `--yes` flag and remote encrypted Cloudflare state. Retain any prior local production state files as operator recovery evidence.
- **Validation boundary**: Do not deploy, rotate secrets, modify Access, or destroy resources during validation. Resource adoption is performed by an authorized apply, not by registration, tests, or a read-only plan.

## Migration safety

- Keep applied SQL in `migrations/` unchanged and preserve every applied migration record. Alchemy skips applied files by name (not stored hash), so editing history can silently diverge databases.
- Both local and production D1 resources declare `migrations: './migrations'` and use Alchemy's native migration provider. On first adoption, Alchemy copies Wrangler's `d1_migrations` history into `__alchemy_migrations` and leaves the old table frozen; never resume Wrangler migration writes afterward.
- Before first authorized adoption, verify the live database identity, complete history through `0067`, schema, and a recoverable backup. Inspect live schema and ledger after any failed or ambiguous migration before re-deploying; never delete recovery evidence such as `__projektor_migration_attempts`.
- Legacy populated upgrades through `0035`, `0041`, `0050`, and `0060` can hit generated-slug collisions. Resolve collisions on an offline restored copy with an explicitly approved mapping, preserving page identity, redirect ownership, versions, and foreign keys, then replay unchanged remaining history. Never treat empty-DB replay as populated-upgrade proof.
- The only reviewed out-of-order gap is `0068_wiki_draft_heads.sql` (required by the versioned Wiki editor) after incident-applied `0069_attachment_review_status.sql`. Any other gap requires offline review before deployment.
- A passing CI run or read-only `vp run plan` does not prove production schema readiness.

## Review gates

- Verify API, Web, and Core artifacts together with native service bindings and no D1 binding on API or Web.
- Verify current membership, credential workspace confinement, revoked grants, archived reads, and interactive-human-only operations inside Core.
- Test expected safe errors, malformed replies, native transport failures, cancellation, and concurrent requests across different bindings.
- Verify browser same-origin rules, cold no-JavaScript rendering and form submission, and desktop/mobile keyboard behavior after hydration.
- Exercise file authorization before bytes, metadata-only `HEAD`, streaming integrity, and cancellation without JSON/base64 buffering.
- Keep failed writes non-destructive, bound D1 parameters and cleanup batches, and preserve retry info on storage deletion failures.
- Test delayed UI mutations with edits made while a request is pending.
- Keep cron bounded and single-owned, and verify deployed names, domains, storage IDs, and Durable Object identities independently of unit tests.
- Do not turn inventory coverage or passing unit tests into a claim of complete security assurance or measured performance improvement.
