# @matter/issue-controller

## Summary

`IssueService` exposes list / get / getActivity / getSessions / getForEditor / create / update / updateContent / setAssignees / setStatus / linkDocument / unlinkDocument / trash / restore / listProperties / createProperty / updateProperty / deleteProperty; `IssueRemoteService` binds them to `matterIssues`. `getSessions(issueId)` returns worker-reported `session_link` rows (`IssueSessionLinkDto`: sessionId/provider/workerId/handoffId/createdAt) for detail display and requires `resource.view`. Failures map to `issue/conflict`, `issue/not-found`, `issue/deliverable-required`. `getActivity` reads existing `activity` rows newest first with `beforeSeq` pagination; no new table. Reads carry Markdown only; the block tree crosses on `getForEditor`. Custom-property definitions and values cross through `IssuePropertyDto` and `IssueDto.customFields` / update patches.

## Configuration

Construct the service with a `MatterDb` and hand the Remote service a caller resolver; the `/host` entry chooses local `matterDb` mounting or a `remote: { url, tokenEnv? }` HTTP backend.

## Remote backend

`apply(ctx, config)` defaults to local mode (resolves `matterDb` and mounts `IssueService`). With `config.remote = { url, tokenEnv? }` it opens no database and mounts `IssueRemoteBackend` over `@matter/matter-http-client` to the standalone Matter data service, forwarding the same `matterIssues` methods. `./service` and `./errors` subpaths expose the transport-neutral service port and wire failure map.

## Model Experience

#### What the model sees

Nothing from this package. Agent tools read and write work items and documents through their own contracts, which reuse these orchestration calls server-side.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Authorization is enforced by the caller resolver / endpoint policy (`resource.view` for reads, issue write actions for mutations); the standalone server resolves the caller from the PAT or session principal.
- Reads are unbatched; list pages and filters arrive with the client data layer.
- Wire shapes omit extension fields (`props`); callers that need them read through the domain.
