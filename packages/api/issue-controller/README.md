# @matter/issue-controller

## Summary

`IssueService` exposes `list` / `get` / `getActivity` / `getForEditor` / `create` / `update` / `updateContent` / `setAssignees` / `setStatus` / `linkDocument` / `unlinkDocument` / `trash` / `restore`; `IssueRemoteService` binds them to `matterIssues`, maps stable issue failure codes, derives status-read hints, and serves normalized paged local activity. Reads carry Markdown only; the block tree crosses only on `getForEditor`.

## Configuration

None. Construct the service with a `MatterDb` and hand the Remote service a caller resolver; `apply`-style host mounting arrives with the host assembly stage. Failure codes include `issue/conflict`, `issue/not-found`, `issue/deliverable-required`, and `issue/transition-invalid` (`{ issueId, from, to, allowed }`). Issue DTOs derive `allowedTransitions` from `@matter/vocab` as a read hint, never a stored field; project SOP actions are not part of the contract. `getActivity` maps existing `activity` rows newest first into `{ source, kind, eventType, seq, actorId, at, payloadJson }` items with `beforeSeq` pagination and adds no table.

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
