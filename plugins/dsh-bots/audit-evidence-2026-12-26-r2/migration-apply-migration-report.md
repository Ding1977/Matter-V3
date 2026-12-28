# dsh_bots v1 → v2 migration (apply)

- source: `/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/r2-migrate-D1ajR4/dsh_bots`
- target: `/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/r2-migrate-D1ajR4/dsh_bots`
- sourceVersion: 2 → targetVersion: 2
- parseErrors: 0

## Tables

- bots: 1
- bot_events: 1
- counters: 1
- activity_sidecar: 1
- activity_events: 0
- activity_links: 0
- activity_usage: 0
- mail_outbox: 1
- delivery_slots: 1
- scheduler_jobs: 1
- worker_runs: 0
- group_rooms: 2
- group_messages: 0
- group_requests: 0
- group_matter_links: 0
- automations: 1
- matter_intents: 2
- idempotency_keys: 0
- worktrees: 1
- bot_shares: 0

## Bots

- bot_a (Alpha, folder alpha): matter-bot → matter-bot; needsNewHome=true; legacy=legacy-home-a

## Unconsumed (frozen export, not replayed)

- mail_outbox owed/inflight: 1
- scheduler_jobs queued/leased/running/waiting: 1
- matter_intents pending: 1

## Bindings

- bot_links generated: 2
- group_rooms with channelId: 1
- group_rooms without channelId: 1
- automations rules: 1 ({"schedule":1})
- old webhook subscriptions: 1
- old schedule targets: 1
- worktrees: 1
