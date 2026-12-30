# @matter/blocks

## Summary

Owns Matter's block tree: 28 block schemas, inline rich text with mentions, pure block operations including atomic split and merge, the canonical Markdown projection, an email HTML renderer, and the Markdown parser that turns agent-written text back into blocks. `blocks_json` stores this tree as the truth for editor-owned documents; `md` and email HTML are render products recomputed from it. Leaf schemas are strict objects, so a leaf that carries `children` fails validation instead of being silently dropped, and the parser and its `mdast` toolchain sit on a subpath so a browser bundle that only reads blocks never loads them.

## Configuration

None. The root entry exports the schemas, helpers (`countBlocks`, `walkBlocks`, `findBlock`, `structuralSignature`), the operations (`applyBlockOps`, `splitBlock`, `mergeBlocks`), and `exportMarkdown`. `@matter/blocks/parse-md` exports `parseMarkdown(markdown, { createBlockId, resolveMention })`: ids come from `<!--bk:id:type-->` comments or the allocator, and a bare `@handle` resolves through `resolveMention` or fails. Every operation is pure and returns a new tree.

The root entry exports the compatibility reader for stored `blocks_json`: `parseStoredBlocks(value)` returns `readonly Block[]`, and `parseStoredBlocksWithReport(value, onDiagnostic?)` also returns the `blocksVersion` seen (`0` for the bare array) and a `BlockCompatDiagnostic[]` list. It accepts both the bare `Block[]` and the envelope `{ blocksVersion: number, blocks: Block[] }` (version 1 is `CURRENT_BLOCKS_VERSION`; a larger version is read best-effort and reported as `future-version`; a non-positive or non-integer `blocksVersion` rejects). On a known block type, unknown fields are stripped recursively (block, inline nodes, marks, container children) and reported as `unknown-field`; an unknown block type or unknown inline type is dropped and reported as `unknown-type`; invalid structure — a wrong field type, a missing required field, a leaf carrying `children`, a block smuggled into inline content — still throws. `parseBlock` and `parseBlockArray` keep the strict behaviour and remain the validator for writes. The stored format is unchanged: `blocks_json` still holds the bare array, so rolling back to strict parsing reads every row this build wrote.

`@matter/blocks/render-html` exports `renderEmailHtml(blocks, options?)` with `EmailRenderOptions` and `EmailTheme`. It returns a complete neutral-light HTML document for email: table layout, inline `style` only, 600px centered container, no `<style>`, `<script>`, or `class`, all text, attributes and URLs escaped, links limited to absolute `http`/`https`/`mailto`/`tel`, images to absolute `http`/`https`/`cid:`, and colors validated against safe formats. Relative URLs become links only when `resolveUrl` resolves them and the result passes the same whitelist. All 28 block types are mapped: prose blocks and tables are fully laid out, callouts render as toned cards, containers expand their children, code-like blocks show monospace source, media blocks become link cards, and attachments, references and unknown blocks stay readable without dropping content. The renderer has no network or storage side effects and stays on a subpath so the root entry remains light. `preview: true` renders for a sand-boxed preview instead of outgoing mail: `http`/`https` image sources become inert placeholders carrying `data-preview-blocked="image"` and `data-blocked-src`, and the document head gains a strict `Content-Security-Policy` plus `referrer=no-referrer`; `cid:` and `data:` images stay loadable. Outgoing mail keeps the default, so recipients receive the original image URLs.

The parser accepts paragraphs, ATX headings, single-level bullet and ordered lists, task items, single-paragraph quotes, dividers, fenced code, images, GFM tables, GitHub alert callouts (`> [!NOTE|TIP|WARNING|CAUTION]` mapped to the `info`/`success`/`warn`/`error` tones), `<details>` toggles, `<!-- synced from matter://block/… -->` synced blocks, block-level `$$` math, and `matter://issue|doc|view|asset|template` reference links. Everything `exportMarkdown` emits parses back to the same block types; `columns` stays flattened by design. It rejects nested lists, multi-paragraph quotes, unknown or malformed alert kinds, unclosed toggles, synced blocks, or math blocks, raw HTML, inline images, inline `$$` math, and malformed id comments, naming the construct in the failure.

## Model Experience

#### What the model sees

Agent tools exchange `md` with the document and work-item controllers; this package owns the projection they read and the rejection rules the controller applies before a write lands.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message order or cache markers.

## Known Limitations and Deferred Work

- Markdown export is lossy by contract: layout (`columns` flattens), synced-block semantics (the `ref` survives, the link to the source block does not), query results, attachment MIME, underline, and colour do not survive; full structure is only available through the editor channel.
- Round-tripping `exportMarkdown → parseMarkdown` preserves block types and canonical Markdown, but not every field: a callout without a tone comes back as `info`, `view.kind` and media `caption`s survive only when the export carries an id comment, and link-shaped media blocks (`video`, `audio`, `pdf`, `bookmark`, `embed`) read back as paragraphs without one.
- Parsing normalizes the input: list markers, setext headings, indented code, and blank-line placement may change, and a loose list becomes one block per item. The guarantee is that exporting the parsed tree reproduces canonical Markdown, not the original bytes.
- Text is not escaped on export, so Markdown metacharacters inside paragraph text are reinterpreted on the way back in; the block tree can change even when the Markdown does not.
- Block operations return a new tree and enforce block revisions; the transaction, `content_rev` bump, audit row, and outbox row belong to the domain packages.
- `splitBlock` and `mergeBlocks` handle text-bearing blocks only; splitting a container is a domain decision made by inserting a sibling.
- `renderEmailHtml` renders outbound email HTML, or a sand-boxed preview with `preview: true`; it does not sanitize untrusted received HTML, fetch remote content, run scripts, embed attachments, or accept arbitrary CSS or class names.
- The compatibility reader drops unknown block types and strips unknown fields: dropped content is visible only through the returned diagnostics (callers must log them to make schema drift observable), and a stripped field is not preserved on the next write. `parseStoredBlocks` returns valid blocks only; it does not turn an unknown type into a placeholder block or translate an older block version's semantics.
- The reader accepts a `{ blocksVersion, blocks }` envelope, but no writer emits one yet; switching the stored format is a separate change.
