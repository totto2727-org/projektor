# shadcn/ui Generated Components and Update Policy

## Scope of customizations

Audited against shadcn CLI `4.21.1` and the official `base-nova` (Base UI) registry on 2026-10-10 (`components.json` is the generator source of truth: `style: base-nova`, `rsc: true`, `tsx: true`, Tailwind v4, `aliases.ui: @/components/generated`, `aliases.utils: @/lib/utils`, `aliases.hooks: @/hooks`, `lucide` icons, CSS at `src/web/styles/shadcn.css`).

Aside from formatting, typed-lint annotations, and JSX nesting extraction for the shared oxlint preset:

- **22 generated UI files** in `src/web/components/generated/` differ from registry output only by importing `cn` from `@/lib/utils` (which re-exports `cn`) instead of `'cn'` directly.
- **`chart.tsx`** imports `'cn'` directly and has no product-specific logic changes (only explicit `String(...)` conversions and render helpers for typed lint).
- **`src/web/hooks/use-mobile.ts`** preserves the official 768px `matchMedia` implementation with explicit types for the shared lint preset.

Visual and product adjustments live outside generated files, in theme CSS, wrappers, and feature components.

## Inventory

- `src/web/components/generated/` (23 generated UI files + 1 app test):
  - `cn` import via `@/lib/utils` only: `alert`, `avatar`, `badge`, `button`, `card`, `checkbox`, `dialog`, `dropdown-menu`, `empty`, `field`, `input`, `label`, `popover`, `select`, `separator`, `sheet`, `sidebar`, `skeleton`, `table`, `tabs`, `textarea`, `tooltip` (`.tsx`).
  - Direct `'cn'` import: `chart.tsx`.
  - App-owned test: `generated.test.tsx`.
- `src/web/hooks/use-mobile.ts`: generated hook.
- `src/web/components/ui/` (10 app-owned compatibility wrappers + `adapters.test.tsx`): `button`, `badge`, `card`, `dialog`, `field`, `input`, `select`, `table`, `empty-state`, `popover`. Never overwrite these with registry output.

## External styling and chart wiring

- `src/web/styles/shadcn.css`, `app.css`, and `tokens.css` map theme tokens (`--bg`, `--text`, `--surface`, `--accent`, `--danger-text`, `--nav-bg`, `.dark` / `[data-theme="dark"]`) and maintain import order (`shadcn.css` -> `tokens.css` -> `global.css`).
- `src/web/features/planning/flow-charts.tsx` and `src/web/features/projects/project-flow-charts.tsx` build the shared Recharts charts on top of generated `chart.tsx`, passing CSS variable colors and stacking raw status counts once for CFD.
- Wiki Markdown tables and overflow containment are handled at the Comark rendering boundary, not by editing `generated/table.tsx`.

## Safe update procedure

1. Review `components.json`, this file, and inline deviation comments in target files. Updating the CLI or runtime dependencies does not update copied component source.
2. Respect the package manager's release-age policy when selecting a new CLI version; record the CLI version and fetch date.
3. Inspect upstream source first with `nix develop --command vp exec shadcn view <component>` into ignored `tmp/shadcn-audit/` instead of running `add --overwrite` directly against `src/web/`.
4. Diff after formatting/import normalization, preserve the `@/lib/utils` import comments in the 22 components, and never overwrite `src/web/components/ui/`, theme CSS, or app tests.
5. Run `nix develop --command vp run ci` and verify affected UI interactions (modal focus, selection, mobile sidebar, light/dark theme, table overflow).
6. Update the audit date, CLI version, and inventory in this file in the same change.
