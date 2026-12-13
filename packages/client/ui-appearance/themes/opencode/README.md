# OpenCode theme data

Source: OpenCode Desktop 2.5.1, `ui/src/theme/themes/*.json`, MIT licensed.

This directory vendors all 47 OpenCode themes: 46 JSON files plus the built-in `oc-2` default captured from the desktop bundle because it is not shipped as a standalone JSON file. The generated catalog keeps OpenCode first, Dune second, and sorts the remaining themes by display name.

Run `node scripts/generate-themes.mjs` after updating any file; the generated catalog records a content hash so the source and runtime data cannot drift silently.
