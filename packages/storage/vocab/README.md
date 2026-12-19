# @matter/vocab

## Summary

Holds the state vocabularies Matter's host domains and browser client must agree on: work-item status, the strict transition table, canonical workflow action identifiers and status availability, type, and priority; project status and health; document source, node kind, visibility, and repository Note lifecycle; the document link roles; and the maximum document depth. `ISSUE_STATUS_TRANSITIONS`, `ISSUE_ACTIONS`, `ISSUE_STATUS_ACTIONS`, and `issueStatusOf` are the shared read-side action and transition vocabulary: actions are guidance only, never stored progress. The module has no imports, so a client bundle can read these values without pulling a domain package and its `node:sqlite` dependency into the browser.

## Configuration

None. The package exports frozen literal arrays plus the union types derived from them; `VOCABULARIES` enumerates every list for gates and tests. Add a value only when a current consumer needs it, and extend the arrays rather than a second hand-written literal.

## Model Experience

#### What the model sees

Nothing directly. Agent tools surface these values only when they return a work item, project, or document field, and the tool contract owns that projection.

#### Token effect

None. The package carries no prompt text, schema, or tool definition.

#### KV Cache effect

None. It emits no request content and does not affect message order or cache markers.

## Known Limitations and Deferred Work

- Only the values P3 consumes are listed; timeline visibility, notification preferences, and cycle/module vocabularies arrive with their owning stages.
- The GitHub mapping between these values and `state` / `state_reason`, labels, and project fields belongs to the P6 sync plugin, not to this package.
