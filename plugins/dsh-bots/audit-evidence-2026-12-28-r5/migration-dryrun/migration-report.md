# dsh_bots v1 → v2 migration (dry-run)

- source: `/Users/dylan/orca/workspaces/matter-v3/firefish/plugins/dsh-bots/audit-evidence-2026-12-28-r5/legacy-fixture`
- target: `/Users/dylan/orca/workspaces/matter-v3/firefish/plugins/dsh-bots/audit-evidence-2026-12-28-r5/legacy-fixture`
- sourceVersion: 1 → targetVersion: 2
- parseErrors: 0

## Tables

- bots: 1
- bot_events: 0
- counters: 2
- activity_sidecar: 0
- activity_events: 0
- activity_links: 0
- activity_usage: 0
- mail_outbox: 0
- delivery_slots: 0
- scheduler_jobs: 0
- worker_runs: 0
- group_rooms: 2
- group_messages: 1
- group_requests: 1
- group_matter_links: 1
- automations: 2
- matter_intents: 0
- idempotency_keys: 0
- worktrees: 0
- bot_shares: 0

## Bots

- bot_1 (Planner, folder planner): matter → matter-bot; needsNewHome=true; legacy=legacy-home-1

## Unconsumed (frozen export, not replayed)

- mail_outbox owed/inflight: 0
- scheduler_jobs queued/leased/running/waiting: 0
- matter_intents pending: 0

## Bindings

- bot_links generated: 1
- group_rooms with channelId: 1
- group_rooms without channelId: 1
- automations rules: 2 ({"webhook":1,"schedule":1})
- old webhook subscriptions: 1 (WHK-7)
- old schedule targets: 1
- worktrees: 0
