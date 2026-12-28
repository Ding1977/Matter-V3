# dsh_bots v1 → v2 migration (dry-run)

- source: `/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/dsh-bots-186-mig-4krivk1l/dsh_bots`
- target: `/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/dsh-bots-186-mig-4krivk1l/dsh_bots`
- sourceVersion: 1 → targetVersion: 2
- parseErrors: 0

## Tables

- bots: 1
- bot_events: 1
- counters: 1
- activity_sidecar: 0
- activity_events: 0
- activity_links: 0
- activity_usage: 0
- mail_outbox: 0
- delivery_slots: 0
- scheduler_jobs: 0
- worker_runs: 0
- group_rooms: 0
- group_messages: 1
- group_requests: 1
- group_matter_links: 1
- automations: 1
- matter_intents: 0
- idempotency_keys: 0
- worktrees: 1
- bot_shares: 0

## Bots

- bot_1 (Planner, folder planner): matter → matter-bot; needsNewHome=true; legacy=legacy-home-1

## Unconsumed (frozen export, not replayed)

- mail_outbox owed/inflight: 0
- scheduler_jobs queued/leased/running/waiting: 0
- matter_intents pending: 0

## Bindings

- bot_links generated: 0
- group_rooms with channelId: 0
- group_rooms without channelId: 0
- automations rules: 1 ({"webhook":1})
- old webhook subscriptions: 1 (SUB-1)
- old schedule targets: 0
- worktrees: 1
