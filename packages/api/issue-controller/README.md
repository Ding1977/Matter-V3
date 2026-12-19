# @matter/issue-controller

## Summary

`IssueService` exposes `list` / `get` / `getForEditor` / `create` / `update` / `updateContent` / `setAssignees` / `setStatus` / `linkDocument` / `unlinkDocument` / `trash` / `restore`; `IssueRemoteService` binds them to the `matterIssues` Remote namespace and maps failures to `issue/conflict`, `issue/not-found`, `issue/deliverable-required`, and `issue/transition-invalid` (details `{ issueId, from, to, allowed }`). Issue DTOs also derive `allowedTransitions` and `actions` from `@matter/vocab` for the current status; these are read hints, never stored fields, and contain no skill names. The block tree crosses the boundary as serialized text on `getForEditor`.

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
