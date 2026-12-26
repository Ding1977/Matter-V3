# @matter/document-controller

## Summary

`DocumentService` exposes `tree` / `list` / `get` / `getForEditor` / `create` / `update` / `updateContent` / `move` / `delete` / `rebuildMd` / `getActivity` / `listLinks` / `listRelations` / `addRelation` / `removeRelation`; `DocumentRemoteService` binds them to the `matterDocuments` Remote namespace and maps failures to `document/conflict`, `document/not-found` and `document/tree-removed`. Reads carry Markdown only; the block tree crosses the boundary as serialized text on `getForEditor`. `tree` is flat compatibility (every node has empty children).

## Configuration

None. Construct the service with a `MatterDb` and hand the Remote service a caller resolver; `apply`-style host mounting arrives with the host assembly stage.

## Remote backend

Document DTOs carry user `labels`, four-state `status`, `visibility` (`workspace` / `private`), resolved `authorName` when the member directory knows it, derived `docTier`/`repoRef`, and `repoModifiedAt` (the disk mtime of a `repo` document; `updatedAt` stays the stored write instant); `create` and `update` accept labels/status/visibility and `create` persists `docTier`/lifecycle. `getActivity` returns normalized activity newest first with `actorName` when resolved; `listLinks` returns `document_link` rows with readable work-item title/status; `listRelations` returns explicit document relations, work-item links, owning project and repository source while filtering invisible targets; `addRelation` and `removeRelation` manage explicit relation edges with self-link/visibility checks. Detail and activity/link/relation reads apply the host visibility predicate. `move` rejects non-null `parentId` with `document/tree-removed` and updates only `sortKey` for `parentId: null`; `delete` removes only the current document.

`apply(ctx, config)` defaults to local mode (resolves `matterDb` and applies the role visibility predicate). With `config.remote = { url, tokenEnv? }` it opens no database and mounts `DocumentRemoteBackend` over `@matter/matter-http-client`; the standalone service applies document visibility from the configured token's role. `./service` and `./errors` subpaths expose the service port and wire failure map.

## Model Experience

#### What the model sees

Nothing from this package. Agent tools read and write work items and documents through their own contracts, which reuse these orchestration calls server-side.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Authorization is enforced by the host/standalone route layer; direct in-process calls bypass role gates.
- Reads are unbatched; list pages and filters arrive with the client data layer.
- Wire shapes omit extension fields (`props`); callers that need them read through the domain.
