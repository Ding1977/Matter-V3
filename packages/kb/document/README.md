# @matter/document

## Summary

Owns flat document records (`/<DOC-id>` stable-id paths, no hierarchy): four-state `status` (`proposed` / `implemented` / `rejected` / `archived`), `workspace` / `private` visibility, workspace user labels, explicit document-to-document relations, two content truths (`matter` keeps the block tree and derives Markdown; `repo` keeps a Git file and stores no blocks), revision-checked metadata/content writes, activity field diffs, and Markdown rebuild.

## Configuration

None. Call `createDocument` / `updateDocumentMeta` / `updateDocumentContent` / `moveDocument` / `deleteDocument` / `rebuildDocumentMd` / `listDocumentRelations` / `addDocumentRelation` / `removeDocumentRelation` / `getDocument` / `listDocuments` / `documentTree` with a `MatterDb` and an `ActorContext`.

- `createDocument` takes a `requestId` and replays it, defaults `status` to `proposed` and `visibility` to `workspace`, and accepts optional `status` / `visibility`. Legacy `parentId` input is ignored; paths are always `/<id>`. Repository documents may also carry `repoModifiedAt` (disk mtime in epoch milliseconds); matter documents reject it.
- `updateDocumentMeta` takes `baseRev`, validates status/visibility enums (status cannot be cleared), accepts `null` to clear `docTier`/`lifecycle`/`repoModifiedAt`, advances only `rev` (never `contentRev`), and records actual changed fields (`from`/`to`) on `document/changed`.
- `moveDocument` rejects non-null `parentId` with `document/tree-removed`; `parentId: null` updates only `sortKey`. `documentTree` returns flat nodes with empty children. `deleteDocument` soft-deletes only the current document and ignores legacy modes.
- `listDocumentRelations` reads both edge directions with optional target visibility filtering; `addDocumentRelation` rejects self-links, dedupes the undirected pair, accepts any non-empty data-driven relation type (default `related`) with optional description, and logs `document/linked` on both endpoint documents; `removeDocumentRelation` soft-deletes an edge and logs `document/unlinked`.
- Labels (`labels_json`) are trimmed, deduplicated user labels; `source`/`doc_tier` are derived read-only system tags and `lifecycle` stays an internal repository-sync column.

## Model Experience

#### What the model sees

Titles, statuses, labels, relations, and Markdown when a tool returns a document. Agents read and write `md` only; the block tree stays behind the editor channel.

#### Token effect

None. The package carries no prompt text or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Repository documents (`source = repo`) carry cached Markdown only; Git indexing and move detection belong to `@matter/repo-docs`.
- `document_link`, delivery gating, and comments are owned by the work-item and interaction stages.
- Relation reads load endpoints individually; large relation sets would benefit from a join-like read.
