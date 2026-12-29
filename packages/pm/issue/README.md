# @matter/issue

## Summary

Owns the work-item domain: readable `ISS-<n>` ids, the fields the GitHub mirror needs (type, priority, `kind` and `area` labels, milestone, dates), a block-tree body with a Markdown projection, any number of assignees, document links with a role, trash and restore, and the close gate that refuses `done` until a `deliverable` link or a recorded no-deliverable reason exists. Every write runs in one transaction that also appends the audit row and the outbox row.

## Configuration

None. `createIssue` takes a `requestId` and writes fields plus body in one call; `updateIssue` / `setIssueStatus` take `baseRev`; `updateIssueContent` takes `baseContentRev` and exactly one channel; `setAssignees` replaces the set; `linkDocument` / `unlinkDocument` take a role from the shared vocabulary. `createIssueProperty` takes a unique name, a supported type and option labels for select / multi; `updateIssueProperty` changes a property type/options and clears its stored values whenever the definition changes; `deleteIssueProperty` removes the definition and every stored value.

## Custom work-item properties

Workspace custom properties (`listIssueProperties`, `createIssueProperty`, `updateIssueProperty`, `deleteIssueProperty`) are defined with types `text` / `number` / `date` / `select` / `multi` / `checkbox` / `url` / `person` / `relation` and ordered option labels (only select / multi take options); `updateIssue` accepts `patch.customFields` keyed by property id, validates each value against its definition, and clears one value with `null`. Deleting a property removes every stored value.

## Bot timeline and ask answers

`appendBotTimeline` writes six bot events to an issue's `activity` (and mirrored outbox row): `bots/step`, `bots/report`, `bots/state`, `bots/ask`, `bots/answer` and `bots/wait`, each paired one-to-one with a source kind. `bots/state` carries one of `working` / `waiting` / `needs_you` / `reviewing` (first-level `issue.status` is untouched); `bots/ask` requires a question (≤140 chars), an `options` array (0–4 `{key≤32, label≤20}` entries), a finite `askedAt`, an optional `recommendedKey` that must match an option, and `multi` / `askFreeText` flags; `bots/answer` is owner-only and needs at least one of `choices` / `text` (≤500 chars); `bots/wait` carries `waitingBy` / `waitingFor`. Ask and answer `uid`s are scoped by issue and ask occurrence: `bots:ask:{issueId}:{askId}` and `bots:answer:{issueId}:{askId}`, later occurrences of the same `askId` on the same issue append `:{n}`. For each `askId` only the latest `bots/ask` counts; an answer covers only the ask before it (`answer.seq > ask.seq`). A repeated `bots/ask` while the latest ask is unanswered returns it as a duplicate; once answered, the same `askId` starts a new ask that can be answered again. Ask/answer dedupe finds every row for an `askId` by probing its per-occurrence uids directly (`bots:ask|answer:{issueId}:{askId}[:{n}]`, contiguous from 1), so dedupe and answering never depend on an activity window. `answerAsk` is the owner-only write path: it targets the latest ask for the `askId` on that issue, returns the answer written after it with `duplicate: true, replayed: false` when another request already answered it, replays the cached answer for the same `requestId` with `duplicate: true, replayed: true`, validates `choices` against the ask's option keys (`choices`/`unknown-option`), limits single-select asks to one choice unless `multi: true` (`choices`/`too-many`), rejects `text` when `askFreeText: false` (`text`/`free-text-not-allowed`), and on a new answer writes `bots/answer` plus `bots/state {state: "working", since, reason: "answer"}` (one state row per ask occurrence: `bots:state:{issueId}:{askId}:answer`, later occurrences append `:{n}`). `answerAsk` is the only entry that validates choices and writes `bots/state(working)`; a direct `appendBotTimeline` `bots/answer` is shape-checked only. `bots/state` uid stays `bots:state:{sourceId}` (source ids are session-scoped and globally unique). `listBotStates` aggregates each issue's latest state (latest `bots/state` row) and newest unanswered ask (latest `bots/ask` per `askId` with no later `bots/answer`) from `activity` read-only, newest bot activity first. When the latest `bots/state` carries `reason: "answer"` (written by `answerAsk`), `listBotStates.actorId` falls back to the most recent bot-written `bots/state` row's actor, or the answer writer when none exists; `bots/state` rows with the same state repeated are not coalesced on the read side. `bots/wait` is activity-stream only and never enters `listBotStates`; the `waiting` secondary state is written with `bots/state`.

## Model Experience

#### What the model sees

Titles, statuses, types, priorities, labels, assignees, and Markdown when a tool returns a work item. The tool contracts own what is exposed; the block tree stays behind the editor channel.

#### Token effect

None. The package carries no prompt text or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- The close gate accepts any single `deliverable` link; review rounds and multi-document acceptance criteria are not modelled.
- Assignees are stored as member ids with no role distinction; "lead" versus "participant" belongs to the identity stage.
- Block-level operations (`applyBlockOps`, `splitBlock`, `mergeBlocks`) are not wired into the domain yet; the body is written through `updateIssueContent`.
- Cycle and module membership, saved views, and intake are out of this stage.
