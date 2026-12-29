# @matter/issue-controller

## Summary

`IssueService` exposes list / get / getActivity / getSessions / getForEditor / create / update / updateContent / setAssignees / setStatus / linkDocument / unlinkDocument / trash / restore / listProperties / createProperty / updateProperty / deleteProperty; `IssueRemoteService` binds them to `matterIssues`. `getSessions(issueId)` returns worker-reported `session_link` rows (`IssueSessionLinkDto`: sessionId/provider/workerId/handoffId/createdAt) for detail display and requires `resource.view`. Failures map to `issue/conflict`, `issue/not-found`, `issue/deliverable-required`. `getActivity` reads existing `activity` rows newest first with `beforeSeq` pagination; no new table. Reads carry Markdown only; the block tree crosses on `getForEditor`. Custom-property definitions and values cross through `IssuePropertyDto` and `IssueDto.customFields` / update patches.

## Configuration

Construct the service with a `MatterDb` and hand the Remote service a caller resolver; the `/host` entry chooses local `matterDb` mounting or a `remote: { url, tokenEnv? }` HTTP backend.

## Remote backend

`apply(ctx, config)` defaults to local mode (resolves `matterDb` and mounts `IssueService`). With `config.remote = { url, tokenEnv? }` it opens no database and mounts `IssueRemoteBackend` over `@matter/matter-http-client` to the standalone Matter data service, forwarding the same `matterIssues` methods. `./service` and `./errors` subpaths expose the transport-neutral service port and wire failure map.

## Bot timeline and secondary state

`appendBotTimeline` accepts six events paired with source kinds: `bots/step` (`dsh-todo`), `bots/report` (`dsh-report`), `bots/state` (`dsh-bot-state`), `bots/ask` (`dsh-bot-ask`), `bots/answer` (`dsh-bot-answer`, owner only) and `bots/wait` (`dsh-bot-wait`). `answerAsk` answers one open ask as the deployment owner (`actor.kind === "owner"`, or the standalone server's `owner` role); it targets the latest ask for the ask id on that issue, only an answer written after that ask (`answer.seq > ask.seq`) counts as already answered and a later call from another request returns `{ok:false, code:"ask-already-answered", duplicate:true}`, while a retry with the same `requestId` replays the cached answer as `{ok:true, duplicate:true, answeredAt}`; choices are validated against the ask's options (`unknown-option`, `too-many` for single select) and `text` is rejected when `askFreeText:false` (`issue/invalid`); ask and answer rows are found by probing their per-occurrence uids (no activity window), so asks/answers never fall out of a dedupe or answer window; a new answer also writes `bots/state(working)` (`reason:"answer"`). `listBotStates` aggregates each visible issue's latest `bots/state` and newest unanswered `bots/ask` from `activity` (no new table), most recent bot activity first, default 100 and cap 1000 (matching the domain cap); `actorId` falls back to the most recent bot-written `bots/state` when the latest state came from `answerAsk`, and `bots/wait` stays activity-only. `toIssueActivityDto` normalizes `kind`: `comment/created`→`comment`, `bots/ask`→`ask` (payload folded to the ask-card shape `{question, steps, total, answeredCount, state}` with `state:"answered"` and the chosen answer when a `bots/answer` with a later `seq` exists for that ask row), `bots/wait`→`wait`, `bots/worker-start`/`bots/worker-finish`→their kinds (reserved mapping; no producer writes these event names yet), everything else `event` with `eventType` kept. `getActivity` reads the first (oldest) 1000 activity rows of an issue in ascending sequence order (`activity.list(..., 1000)`, an existing window behavior kept unchanged) and folds ask cards with answers found only among those rows; an ask whose answer falls outside that early window renders as open, and activity newer than the first 1000 rows is not returned. The `bots/ask` card returned by `appendBotTimeline` resolves answers from the issue's newest 10,000 activity rows. ui-matter's event description table does not yet have keys for `bots/state`, `bots/answer` or `bots/wait` (follow-up on the ui-matter side). The host-side `IssueSecondaryStateDto` is assembled by dsh-bots: `botId`/`botName` resolve from `dsh_bots` and `worker` comes from local worker runs, while Matter supplies `state`/`since`/`actorId`/`ask`.

## Model Experience

#### What the model sees

Nothing from this package. Agent tools read and write work items and documents through their own contracts, which reuse these orchestration calls server-side.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- `listBotStates` scans every visible issue and reads up to 10,000 newest activity rows per issue (N+1 queries); polling callers should keep its cadence modest until an aggregate query exists.
- Authorization is enforced by the caller resolver / endpoint policy (`resource.view` for reads, issue write actions for mutations); the standalone server resolves the caller from the PAT or session principal.
- Reads are unbatched; list pages and filters arrive with the client data layer.
- Wire shapes omit extension fields (`props`); callers that need them read through the domain.
