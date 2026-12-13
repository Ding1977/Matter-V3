# OpenCode theme data

Source: OpenCode Desktop 2.5.1, `ui/src/theme/themes/*.json`, MIT licensed.

This directory vendors the first-release subset:

| File | Theme |
|---|---|
| `oc-2.json` | OpenCode |
| `dune.json` | Dune |
| `nord.json` | Nord |
| `catppuccin.json` | Catppuccin |
| `tokyonight.json` | Tokyonight |
| `gruvbox.json` | Gruvbox |
| `solarized.json` | Solarized |
| `github.json` | GitHub |

`oc-2.json` is OpenCode's built-in default, captured from the desktop bundle because it is not shipped as a standalone JSON file.

Run `node scripts/generate-themes.mjs` after updating any file; the generated catalog records a content hash so the source and runtime data cannot drift silently.
