# Reimplementation readiness decision

**Current revision (`eb5f4fef` target, reviewed contract): still not rewrite-ready.** After explicitly reviewing the Wiki list default rather than copying the regenerated inventory, the full formal command including drift checking passes on the new base. [Issue relations](domains/relations/links.fsl) adds a twelfth finite model (80 explicitly explored states) and 15 model-selected observations using an independent HTTP implementation of the test driver. Both endpoint lists and issue details were checked following creation, rejection, deletion, and parent cascade. The fresh three-Worker check passes these steps in addition to the session, Sprint and MCP examples. At that cut there were 45 partial mappings and 565 unmapped obligations out of 610. The [private service boundary](domains/rpc/README.md) adds a thirteenth finite model (155 states), a portable two-sided failure protocol and 42 model-selected codec observations. All 223 named private RPC methods now have positional inputs and selected success codecs. This advances one global obligation, not 223 business-logic claims. The current ledger has 46 partial and 564 unmapped obligations out of 610. No complete claim has been approved. The table and probe commands below preserve the original baseline and the exact initial discrepancy.

**Do not treat this baseline as a full specification or a replacement.** Its authored models cover 11 projections of the system at `4007ae56`. A team with only the FSL, JSON, and port protocol can reproduce the examples, but cannot infer every required behavior without consulting the existing implementation. No candidate implementation of Projektor has passed a whole-system comparison. The system model and the reference Workerd are different subjects of verification.

## What the evidence actually covers

| Decision                          | Evidence                                                                                                                                                                                                                                                                                      | Limit                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model consistency                 | FSL 5.3.0, strict tags, vacuity and deadlocks; explicit exploration closed each of 11 finite abstractions. The composed `ProjektorSystem` closed at 193 states.                                                                                                                               | Not a proof about unbounded cardinalities, a live implementation, or every deployment execution. Independently passing component models do not prove cross-component refinement. |
| Native implementation conformance | Three system vectors (33 commands and three resets), including competing starts, issue/lease/file ownership and archived private versus public visibility. Wiki trash has 29 additional selected actions. Workerd run: 15 files, 110 tests total, including independent existing regressions. | Distinguish model-selected actions from independently authored example tests. D1/R2 fault and time assumptions are bounded; a modeled failure was not necessarily injected.      |
| Portable HTTP conformance         | Three actual Workers with private local storage. 270 session form requests, 13 sprint observations and 9 MCP discovery/workflow observations. The latter also checks the 22 domain partitions and all 123 built-in descriptors plus exact workflow payload/version.                           | Tests use Python's standard HTTP client. They do not emulate keyboard navigation, render SSR, or run an entire replacement. Discovery does not execute every tool.               |
| Replacement-ready specification   | 602 named public/private operations and eight system obligations at this baseline. `python3 formal/readiness.py --list` enumerates them.                                                                                                                                                      | No reviewed complete specification claims. No reviewed candidate-replacement claims. Existing schema/result catalogs are not counted as behavioral coverage.                     |

| Baseline surface                                                                                    | Named or global obligations | Partial evidence link | No behavioral evidence linked |
| --------------------------------------------------------------------------------------------------- | --------------------------: | --------------------: | ----------------------------: |
| REST, OAuth, MCP HTTP ingress and callbacks                                                         |                         167 |                    34 |                           133 |
| Web                                                                                                 |                          89 |                     1 |                            88 |
| MCP tool contracts                                                                                  |                         123 |                     2 |                           121 |
| Private Core API operations                                                                         |                         153 |                     3 |                           150 |
| Private Core Web operations                                                                         |                          70 |                     0 |                            70 |
| System-wide (topology, external ports, migrations, browser, binary, recovery, optional integration) |                           8 |                     0 |                             8 |
| **Total**                                                                                           |                     **610** |                **40** |                       **570** |

A partially evidenced operation is not necessarily close to completion. Unmapped means no link was reviewed in this register, not that the product has no tests. Counts are for this revision, not production usage.

## Work still required for the user's cutoff

1. **Shared state and composition.** Define the full entity/reference/clock model, durable identities, alternate human/project references, role/grant evolution and mutation ownership. Specify authoritative order and allowed nondeterminism when membership, claims, draft heads, and metadata change concurrently. Map each action in every component to a state projection or a refinement of the same system, not parallel stories about similarly named entities.
2. **Domain semantics.** Implement every listed query and mutation as a transition or executable query. Missing families include issue numbering/hierarchy/links, catalogs and custom fields, groups/provisioning/tombstones, feedback admission and summary, realtime, playbooks, analytics/search/ranking, Wiki revisions/relationships/exports, and project and workspace lifecycles. For each, specify successful effects, rejection precedence, returned and omitted fields, ordering, scope and side effects. See the [family-specific register](coverage.md) for finer cuts.
3. **Observable adapters.** Bind each transition to REST and private RPC, each applicable MCP tool, browser SSR and form outcome, and binary ports. Distinguish input syntax, normalization, omitted vs cleared values, safe errors, protocol envelopes, response headers, stream ownership/cancellation, and capability checks before reads. A private operation name is neither a public method nor a portable contract.
4. **Time, storage and recovery.** Specify deadlines and clock boundaries, pagination/batch/cleanup cursors, retryable and terminal storage outcomes and interruption windows across D1, separate KVs, R2, OAuth and limiter ports. Specify how a new runtime reads the deployed logical schema and ledgers. Include restored, representative offline data and restart tests. Never use production state or an authorized deploy as a unit test.
5. **Release review.** Generate coverage for error and concurrent paths as well as happy paths. Challenge each portable oracle with changed outputs or semantics. Replay the reference implementation at the exact merge base, separately from FSL proof. Verify the replay protocol can target other languages. An independent reviewer must decide whether the evidence satisfies each axis before adding a [specification claim](specification-claims.json). A team need not implement a complete replacement to write a complete specification. A proposed replacement itself additionally needs independent, retargeted replay.

The cutoff to publish an independently validated _complete_ specification is zero missing **reviewed** specification obligations, not a fixed number of FSL lines, scenarios or invocations. Marking everything reviewed without sufficient semantics and evidence does not pass the human review.

## Rerun on the pushed #24 revision

**Observed on `eb5f4fef` with the unchanged `5b21295b` contract, in a new detached clone:** all 11 model checks, selected native and independent regressions (15 files, 110 tests), vector regeneration and the negative controls passed. The full formal command then correctly **failed its drift check**: no catalog entries were added or removed, but `domain-input:wiki/ListWikiTrashInputSchema` now declares the whole-input default `{limit:50,offset:0}` in addition to its field defaults. No expected contract was overwritten. Separately, the three-Worker command passed all 270 session cases and both Sprint and MCP/workflow replays. This single changed catalog row is **not** the only behavioral difference: for example, it does not represent the issue-link JSON field ownership change below. The target's full CI and Playwright E2E were not run by this readiness probe.

Use only a **new detached local clone**, not a shared implementation worktree. Prepare from a local repository that already contains both commits. Installing development dependencies uses the locked package set; testing does not need deployment credentials. The commands deliberately preserve failures and do not accept new inventories automatically.

```sh
TARGET=eb5f4fefd9bd3b79dd85da7a7bb425c2bcb30ec6
BASE=4007ae56
FORMAL=5b21295b3e5baced7c46952da0391f05ae26e2de
HERE=$(git rev-parse --show-toplevel)
mkdir -p "$HERE/tmp/formal"
PROBE=$(mktemp -d "$HERE/tmp/formal/review.XXXXXX")
git clone --local --no-hardlinks --no-checkout "$HERE" "$PROBE/source"
git -C "$PROBE/source" checkout --detach "$TARGET"
git -C "$HERE" diff --binary "$BASE" "$FORMAL" -- formal tsconfig.json > "$PROBE/contracts.patch"
git -C "$PROBE/source" apply --check "$PROBE/contracts.patch"
git -C "$PROBE/source" apply "$PROBE/contracts.patch"
cd "$PROBE/source"
git add -- formal tsconfig.json  # Include new fixture sources in Nix's local flake source.
test "$(git rev-parse HEAD)" = "$TARGET"
nix develop --command vp install --frozen-lockfile
FSL=/absolute/path/to/fslc sh formal/check.sh
PYTHONDONTWRITEBYTECODE=1 python3 formal/domains/browser/check.py
python3 formal/readiness.py --require-spec-complete
```

Run the formal, three-Worker and readiness gates separately when collecting diagnostic results, so one expected mismatch does not hide other observations. For acceptance, all applicable gates must pass. Then run the target's own `nix develop --command vp run ci` and `nix develop --command vp run e2e` separately; a scoped contract run does not replace either. Review known base deltas in the HTTP body schemas, issue-link field ownership, text units, parser budgets and bindings. For example, the target no longer allows a JSON `sourceIssueId` to override the route parameter. A review must reconcile incompatible behavior explicitly rather than preserving the old example by weakening a guard.
