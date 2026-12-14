# @matter/blocks

## Summary

Owns Matter's block tree: 28 block schemas, inline rich text with mentions, pure block operations including atomic split and merge, the canonical Markdown projection, and the Markdown parser that turns agent-written text back into blocks. `blocks_json` stores this tree as the truth for editor-owned documents; `md` is recomputed from it. Leaf schemas are strict objects, so a leaf that carries `children` fails validation instead of being silently dropped, and the parser and its `mdast` toolchain sit on a subpath so a browser bundle that only reads blocks never loads them.

## Configuration

None. The root entry exports the schemas, helpers (`countBlocks`, `walkBlocks`, `findBlock`, `structuralSignature`), the operations (`applyBlockOps`, `splitBlock`, `mergeBlocks`), and `exportMarkdown`. `@matter/blocks/parse-md` exports `parseMarkdown(markdown, { createBlockId, resolveMention })`: ids come from `<!--bk:id:type-->` comments or the allocator, and a bare `@handle` resolves through `resolveMention` or fails. Every operation is pure and returns a new tree.

The parser accepts paragraphs, ATX headings, single-level bullet and ordered lists, task items, single-paragraph quotes, dividers, fenced code, images, GFM tables, and `matter://` reference links. It rejects nested lists, multi-paragraph quotes, GitHub alert callouts, `<details>` toggles, synced blocks, block-level `$$` math, raw HTML, inline images, and malformed id comments, naming the construct in the failure.

## Model Experience

#### What the model sees

Agent tools exchange `md` with the document and work-item controllers; this package owns the projection they read and the rejection rules the controller applies before a write lands.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message order or cache markers.

## Known Limitations and Deferred Work

- Markdown export is lossy by contract: layout, synced-block semantics, query results, attachment MIME, underline, and colour do not survive; full structure is only available through the editor channel.
- Parsing normalizes the input: list markers, setext headings, indented code, and blank-line placement may change, and a loose list becomes one block per item. The guarantee is that exporting the parsed tree reproduces canonical Markdown, not the original bytes.
- Text is not escaped on export, so Markdown metacharacters inside paragraph text are reinterpreted on the way back in; the block tree can change even when the Markdown does not.
- Block operations return a new tree and enforce block revisions; the transaction, `content_rev` bump, audit row, and outbox row belong to the domain packages.
- `splitBlock` and `mergeBlocks` handle text-bearing blocks only; splitting a container is a domain decision made by inserting a sibling.
