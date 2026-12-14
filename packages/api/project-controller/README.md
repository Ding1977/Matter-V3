# @matter/project-controller

## Summary

`ProjectService` exposes `list` / `get` / `create` / `update` / `archive`; `ProjectRemoteService` binds them to the `matterProjects` Remote namespace and maps a stale revision to `project/conflict` and a missing row to `project/not-found`. Wire shapes carry JSON-safe scalars only: the domain's `props` escape hatch stays off the contract.

## Configuration

None. Construct the service with a `MatterDb` and hand the Remote service a caller resolver; `apply`-style host mounting arrives with the host assembly stage.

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
