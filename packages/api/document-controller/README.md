# @matter/document-controller

## Summary

`DocumentService` exposes `tree` / `list` / `get` / `getForEditor` / `create` / `update` / `updateContent` / `move` / `delete` / `rebuildMd` / `getActivity` / `listLinks`; `DocumentRemoteService` binds them to the `matterDocuments` Remote namespace and maps failures to `document/conflict` and `document/not-found`. Reads carry Markdown only; the block tree crosses the boundary as serialized text on `getForEditor`.

## Configuration

None. Construct the service with a `MatterDb` and hand the Remote service a caller resolver; `apply`-style host mounting arrives with the host assembly stage.

## Remote backend

Document DTOs carry user `labels` plus derived `docTier`/`repoRef`; `create` and `update` accept labels and `create` persists `docTier`. `getActivity` returns normalized activity newest first, and `listLinks` returns `document_link` rows with readable work-item title/status; detail and activity/link reads apply the host visibility predicate.

`apply(ctx, config)` defaults to local mode (resolves `matterDb` and applies the role visibility predicate). With `config.remote = { url, tokenEnv? }` it opens no database and mounts `DocumentRemoteBackend` over `@matter/matter-http-client`; the standalone service applies document visibility from the configured token's role. `./service` and `./errors` subpaths expose the service port and wire failure map.

## Model Experience

#### What the model sees

Nothing from this package. Agent tools read and write work items and documents through their own contracts, which reuse these orchestration calls server-side.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Authorization is not enforced here: the caller resolver always answers the deployment owner until the identity stage lands.
- Reads are unbatched; list pages and filters arrive with the client data layer.
- Wire shapes omit extension fields (`props`); callers that need them read through the domain.
