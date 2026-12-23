# @matter/document

## Summary

Owns the document tree: folder and document nodes with stable-id paths (a parent may be a folder or another document), workspace user labels, two content truths (`matter` keeps the block tree and derives Markdown; `repo` keeps a Git file and stores no blocks), revision-checked metadata and content writes, move invariants (no cycles, depth limit, subtree path rewrite), explicit delete modes, and a Markdown rebuild that repairs drift from the block truth.

## Configuration

None. Call `createDocument` / `updateDocumentMeta` / `updateDocumentContent` / `moveDocument` / `deleteDocument` / `getDocument` / `listDocuments` / `documentTree` / `rebuildDocumentMd` with a `MatterDb` and an `ActorContext`. `createDocument` takes a `requestId` and replays it; `updateDocumentContent` takes `baseContentRev` and exactly one channel (`md` or `blocks`); `moveDocument` takes `baseRev`. `createDocument.labels` and `updateDocumentMeta.patch.labels` take workspace user labels (trimmed, deduplicated, blank entries rejected) and advance only `rev`, never `contentRev`; system tags such as source, tier and lifecycle are derived by readers and never stored in `labels`.

## Model Experience

#### What the model sees

Titles, paths, statuses, and Markdown when a tool returns a document. Agents read and write `md` only; the block tree stays behind the editor channel.

#### Token effect

None. The package carries no prompt text or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Tree operations read the workspace's live nodes inside the transaction; at very large trees this needs an indexed descendant query.
- Repository documents (`source = repo`) carry cached Markdown only; indexing Git, detecting moves, and the propose-edit flow belong to the later repository-docs plugin.
- `document_link`, delivery gating, and comments are owned by the work-item and interaction stages.
- Moving a node rewrites paths but does not re-sort sibling pages beyond the explicit `sortKey`.
