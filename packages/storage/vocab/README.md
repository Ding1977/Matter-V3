# @matter/vocab

## Summary

Shared state vocabularies for host domains and the browser: work-item statuses, the strict transition table, initial status, type and priority; project status and health; document kinds, visibility, link roles and Note lifecycle. Exports frozen literal arrays, derived union types and `VOCABULARIES`; transition reads use `ISSUE_STATUS_TRANSITIONS` and `issueStatusOf`. The module has no imports, so browser bundles stay free of SQLite.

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
