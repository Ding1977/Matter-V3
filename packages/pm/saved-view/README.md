# @matter/saved-view

## Summary

Owns persisted view configurations for Matter's project issue tabs: a view is a
lens (list, board or timeline layout, filters, grouping, sorting and display switches)
attached to one project scope. It never owns work items or stores query results.

## Domain Surface

`createSavedView` / `updateSavedView` / `deleteSavedView` / `reorderSavedViews` /
`getSavedView` / `listSavedViews`, plus the pure `normalizeSavedViewConfig` and
`SAVED_VIEW_SCOPE_KINDS`. Names are unique among live views in one scope. The
view id is `SV-<n>`; metadata writes carry `baseRev`; creates carry `requestId`
for idempotent replay. Every write runs in one transaction with the audit row,
outbox row and idempotency record. Configs reject any `projectId` key because the
read surface injects the owning project filter and the view must not bypass it.

## Configuration

None. Construct calls with a `MatterDb` and `ActorContext`; pass an optional
`now` clock. `scopeKind` accepts `project` now and reserves `workspace` for a
later shared-view slice. `config` schema version 1 carries `type`
(`list | board | timeline`), optional `query`, `filter` conditions, `groupBy`,
`sort`, `sortDir` and `display` flags (including optional `display.timeline`
with continuous `zoom` in pixels per day plus `showHead`, `showToday`,
`showMilestones` and `showUnscheduled` for timeline views) inside a bounded
JSON-safe object.

## Model Experience

#### What the model sees

None. The package emits no prompt text or tool definition.

#### Token effect

None.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Only `project` scope is enabled by the controller; workspace-scoped views and
  their separate authorization action are deferred.
- View configs are validated structurally, not against the full client filter
  field vocabulary; the client and controller share the same versioned shape.
- No server-side view sharing, subscriptions or defaults; list read pagination is
  also outside this package.
