# @matter/ui-appearance

## Summary

Host-backed appearance themes for the Matter V3 client. The Host half registers the `ui-appearance` settings namespace and injects the selected theme into the index response before the app loads. The Client half registers a Theme row in the General settings group and applies the selected family through the official `ctx.theme.overrideTokens` layer.

The package ships the DSH default plus all 47 OpenCode themes, with OpenCode first and Dune second. The official `@deepseek-ai/dsh-client-ui-theme` package remains the owner of color tokens, `light / dark / system`, and the active theme snapshot. This package never defines a second `--dsw-*` layer.

## Use this package

This package is a standard DSH bundle: `dsh.bundle.patch` points at `cordis.patch.yml`, which inserts the `ui-appearance` row (`@matter/ui-appearance`). Install it into a profile by adding the package directory in DSH's Plugins → Add plugin, or by adding the package to the profile's `dsh.profile.bundles`; the profile no longer needs a hand-written `insert` row. Its plugin page uses `locale/en.json`, `locale/zh.json`, and `icon.svg`; runtime files are listed in `package.json` `files`.

The bundle contributes only the Host settings namespace and the `settings.general.item` row inside Settings → General. It adds no `main` panel and no `sidebar.panellist` navigation entry. The Host assembly must mount the package's Host entry so the index can carry the selected tokens and pin the browser tab title to `Matter v3`. The Client assembly must inject `slots`, `locale`, `configForms`, and `theme`; without the official theme service the row still renders, but no token layer is applied.

`ui-appearance.theme` stores a family id. `dsh` applies no overrides. An unknown id falls back to `dsh` at render and boot time.

```ts
import { apply } from "@matter/ui-appearance"
import { apply as applyClient } from "@matter/ui-appearance/client"
```

## Understand the implementation

The theme bridge is one pure function, `materializeOpenCodeTheme`. It builds paired light/dark values from the vendored palette seeds in three layers:

1. DSH static color scales (`--dsw-static-*`) rebuilt from the OpenCode seeds;
2. literal DSH aliases such as borders, menus, tooltips, syntax, JSON, and diffs;
3. explicit OpenCode `overrides` for author-selected syntax and surface colors.

The Client stores only the family id and hands the paired values to `ctx.theme.overrideTokens("ui-appearance", tokens)`. The official runtime resolves `system` and folds the correct half of each pair. The Host uses the same materializer to emit `html body` and `html body[data-ds-dark-theme]` declarations in the index, so the first paint matches the selected theme when the Host entry is mounted. The boot style wins by scope, not by injection order: `html body` outranks the official `:root` declarations wherever the host appends the row.

Sidebar glass tokens (`--dsw-specific-sidebar-glass-*`, `tint`, and `wash-*`) keep their alpha and let the component's backdrop filter continue to blur the surface; the theme changes the tint, not the transparency or blur.

### Why the macOS sidebar is not a flat theme color

On macOS the layout column is transparent and paints `--dsw-specific-sidebar-tint` plus the two `wash-*` gradients over the window's native vibrancy. The visible color is therefore `desktop backdrop × transparency + theme tint + wash`, not a single `--dsw-alias-*` value. DSH's default palette deliberately uses a blue/indigo wash there. The bridge replaces those washes with the active theme's interaction/accent colors but keeps the native 40% light / 50% dark tint alpha, so the theme colors the glass without hiding the desktop behind it. A completely flat sidebar would require dropping vibrancy, which this package does not do.

Vendored themes live in `themes/opencode/`. `scripts/generate-themes.mjs` regenerates `src/themes.generated.ts` and records a content hash per file. Do not edit the generated module by hand.

## Model Experience

#### What the model sees

Nothing. This is a display-only settings surface.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- First-paint theming requires the Host entry in the target DSH profile. A profile without it falls back to the official palette until the Client applies the layer.
- The catalog vendors all 47 OpenCode themes. Adding another theme is a data change plus catalog-hash regeneration, not a runtime change.
- The bridge is a semantic approximation, not a pixel copy of OpenCode. There is no automated contrast gate yet: all 47 vendored themes are published as-is; contrast review is deferred.
- Custom theme import, app-wide zoom, reduced-motion control, and a dedicated Appearance section are deferred.
- Theme selection writes through the existing Host settings document; this package adds no local storage key.
