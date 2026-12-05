---
name: verify-wiki-trash
description: Verify Projektor Wiki trash and restore when roles, project grants, workspace isolation, or slug reuse change. Checks the FSL model and replays selected model traces against built local Workers without deployment or CI changes.
---

# Verify Wiki trash and restore

Read the [Wiki trash contract](../../../docs/formal/wiki-trash.md). Use an isolated Projektor checkout with locked dependencies installed, the project's Nix development environment, and `FSL` set to the absolute path of the trusted FSL 5.3.0 compiler. Do not point the Worker fixture at production.

From the Projektor root, check the model before running the implementation replay:

```sh
model=docs/formal/wiki-trash.fsl
"$FSL" fmt --check "$model"
"$FSL" check "$model"
"$FSL" lint --strict-names "$model"
"$FSL" verify --engine bmc --depth 8 --strict-tags --deadlock error --vacuity error --no-cache "$model"
"$FSL" verify --engine induction --depth 8 --k 3 --strict-tags --deadlock error --vacuity error --no-cache "$model"
"$FSL" verify --engine explicit --strict-tags --deadlock error --vacuity error --no-cache "$model"
"$FSL" mutate --depth 6 --by-requirement --oracle-attribution "$model"
```

In the same checkout, prepare the adapter and run the existing Workers test project. The fixture builds the API and Core and applies migrations to local D1. Do not commit the temporary test or generated JSON.

```sh
(
  set -eu
  replay=tests/native-workers/wiki-trash-model.tmp.test.ts
  vectors=tests/native-workers/wiki-trash-model.tmp.json
  test ! -e "$replay" && test ! -e "$vectors" || exit 1
  trap 'rm -f -- "$replay" "$vectors"' EXIT
  "$FSL" conformance --depth 6 docs/formal/wiki-trash.fsl > "$vectors"
  cp tests/native-workers/wiki-trash.replay.ts "$replay"
  nix develop --command vp lint --type-aware "$replay"
  nix develop --command vp test run --project workers "$replay"
)
```

Report model results and Workerd results separately. For a mismatch, record the trace, action, caller, expected result, and observed outcome. Do not change the oracle to match an unintended response. If Workerd or FSL is unavailable, report which check could not run.
