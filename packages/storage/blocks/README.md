# @matter/blocks

## Summary

Owns Matter's block tree: 28 block schemas, inline rich text with mentions, pure block operations including atomic split and merge, and the canonical Markdown projection. `blocks_json` stores this tree as the truth for editor-owned documents; `md` is recomputed from it. Leaf schemas are strict objects, so a leaf that carries `children` fails validation instead of being silently dropped.

## Configuration

None. The package exports the schemas, helpers (`countBlocks`, `walkBlocks`, `findBlock`, `structuralSignature`), the operations (`applyBlockOps`, `splitBlock`, `mergeBlocks`), and `exportMarkdown`. Every operation is pure and returns a new tree.

## Model Experience

#### What the model sees

Nothing directly. Agent tools exchange `md` with the document and work-item controllers; this package owns the projection they read and the rejection rules the controller applies before a write lands.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message order or cache markers.

## Known Limitations and Deferred Work

- Markdown export is lossy by contract: layout, synced-block semantics, query results, attachment MIME, underline, and colour do not survive; full structure is only available through the editor channel.
- Block operations return a new tree and enforce block revisions; the transaction, `content_rev` bump, audit row, and outbox row belong to the domain packages.
- `splitBlock` and `mergeBlocks` handle text-bearing blocks only; splitting a container is a domain decision made by inserting a sibling.
- The Markdown parser and its rejection list land with the write path; until then only `md` export exists, so an `md`-first write path must not rely on this package to parse.
