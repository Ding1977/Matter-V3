# @matter/tool-project

## Summary

Shared `matter_project` contract and local-first operations for the DSH native
tool surface: read project summary/progress/health, derive a cited progress
update draft, and publish an update through the same authorized write path as
humans. MCP keeps its own transport adapter over the same project domain.

## Configuration

None. `runProjectAction` takes a `MatterDb`, workspace, `ActorContext`, optional
clock and flat tool arguments.

## Model Experience

#### What the model sees

The `matter_project` tool exposes `list` / `get` / `draftUpdate` / `createUpdate`.
`draftUpdate` returns a read-only Markdown draft plus citations and never changes
project health; `createUpdate` freezes a snapshot through the domain write path
with `project.write` permission.

#### Token effect

Fixed schema cost for one tool plus result JSON proportional to returned project
summaries or a short draft body.

#### KV Cache effect

None. The package emits no request content and does not affect message ordering
or cache markers.

## Known Limitations and Deferred Work

- Actions are limited to project reads, draft generation and progress-update
  publishing; milestone and roster writes remain on the MCP surface.
- The draft is deterministic from current counts and milestones, not an LLM
  narrative; a model may refine `md` before calling `createUpdate`.
