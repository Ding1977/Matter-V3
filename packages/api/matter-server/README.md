# @matter/matter-server

## Summary

Standalone Matter data service: one Node process owns one SQLite file and exposes `POST /api/<namespace>/<method>` JSON endpoints mirroring the controllers, `GET /api/v1/events?since=N` SSE frames, `POST /mcp` MCP JSON-RPC tools, the Agent Channel/Worker/auth HTTP surface (`/api/v1/agent-channels*`, `/api/v1/agent-worker`, `/api/v1/agent-register`, `/matter/auth/*`, `/channels`) and `GET /healthz`, authenticated by bearer personal tokens (plus browser Cookie sessions on `/matter/auth/*` and `/mcp`), with no DSH or LLM dependency.

## Commands

```sh
matter-server [--host <ip>] [--port 3211] [--db <file>] [--workspace <id>] [--repo-root <abs path> --repo-id <id>]
matter-server admin bootstrap --db <file> --email <email> --name <name> [--workspace <id>]
matter-server admin member add --db <file> --workspace <id> --email <email> --name <name> --role viewer|member|admin|owner
matter-server admin token issue --db <file> --workspace <id> --login <email> [--name <label>]
matter-server admin token revoke --db <file> --workspace <id> --login <email> --token-id <id>
```

Run `pnpm exec tsx packages/api/matter-server/src/cli.ts …` from the repository, or build the package and run `node --experimental-transform-types packages/api/matter-server/lib/cli.js …`. Defaults: `--host 127.0.0.1`, `--port 3211`, `--db ~/.dsh-matter-v3/data/matter.sqlite`, `--workspace default`. `--host` accepts one concrete address and rejects wildcard binds. `--repo-root` and `--repo-id` must be given together; `--repo-root` must be an absolute checkout path. When both are present the service syncs that checkout at startup (1.5 s delay, then every 5 minutes) into `source = repo` pointer rows (`md` and blocks are never stored) with actor `{ kind: "service", actorId: "repo-docs" }` and logs one summary line per tick (`repo-docs: <repoId> <n> candidates created=… updated=… moved=… removed=… unchanged=…`). Git renames are read from `git diff -M --name-status` between in-memory HEADs; a non-git root logs a warning and still syncs. Environment: `MATTER_ALLOWED_ORIGINS` (explicit CORS allow-list) and `MATTER_OIDC_*` (issuer/client/redirect/secret or Keychain account references; OIDC disabled when no issuer). Admin commands refuse to run while a live server holds the database lock.

Launchd plist example (keep the token in the environment, not in the plist):

```xml
<key>ProgramArguments</key>
<array>
  <string>/usr/local/bin/pnpm</string>
  <string>exec</string>
  <string>tsx</string>
  <string>packages/api/matter-server/src/cli.ts</string>
  <string>--host</string><string>192.168.3.153</string>
  <string>--port</string><string>3211</string>
  <string>--db</string><string>/Users/dylan/.dsh-matter-v3/data/matter.sqlite</string>
  <string>--workspace</string><string>default</string>
  <string>--repo-root</string><string>/Users/dylan/projects/matter-v3</string>
  <string>--repo-id</string><string>matter-v3</string>
</array>
```

## Endpoints

- `POST /api/<namespace>/<method>` with `Authorization: Bearer <PAT>` and body `{ "args": { ... } }`. The method set mirrors every controller `@Remote` surface except the streaming `matterEvents/follow`, which is served by SSE. `matterIdentity` exposes the workspace (organization) profile, member / invitation / role / account status / password / personal token / session / per-resource grant / external identity administration, aggregated member directory and profile reads (`listMemberDirectory`, `getMemberProfile`), plus Agent onboarding (`registerAgent`, `createAgentRegistrationCode`, `listAgentChannels`, `listMemberChannels`); `matterTeams` exposes team and roster management; `matterComments` exposes `list` / `create` for work-item, project and document comments; `matterChannels` exposes all 34 Agent Channel controller methods; `matterIssues` includes `getSessions` for worker-reported `session_link` rows. Responses use `{ ok: true, value }` or `{ ok: false, error: { code, message, details? } }`; authenticated domain/permission/argument failures return HTTP 200 with the error code in the envelope.
- `GET /api/v1/events?since=N` streams outbox frames as SSE with the same `seq`/`reset` semantics as the realtime controller. Accepts a Bearer PAT; a token whose role and scopes do not allow `resource.view` gets HTTP 403 `forbidden`; each event re-checks the role, scope, team scope and private-document grant.
- `POST /mcp` serves MCP JSON-RPC over HTTP (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`) with the seven tools from `@matter/mcp`; accepts a Bearer PAT or same-origin Matter Cookie (writes need CSRF) and answers missing/invalid tokens with HTTP 401. Reads and `matter_watch` apply the same channel-participant, team and private-document visibility filters.
- Agent Channel routes are delegated to `@matter/mcp/http`: `GET /api/v1/agent-channels` / `/{channelId}` / `/{channelId}/messages` / `/events` (SSE), `POST /api/v1/agent-worker` (Bearer PAT with `channel.work` only: inbox/readMessages/accept/heartbeat/complete/fail/approval/`registerWorker`/`heartbeatWorker`), anonymous single-use `POST /api/v1/agent-register`, `GET /channels` reference panel, and `/matter/auth/*` (`setup/login/logout/me/change-password/oidc/*`). `POST /api/v1/agent-worker` complete/fail fields `sessionId/provider/workerId` are persisted to `session_link` when the handoff is linked to an issue.
- Schema version 32 adds team/resource-grant/project-v3/saved-view tables (v27), `agent_channel_worker` (v28), `agent_registration_code` (v29), `session_link` (v30), `document.labels_json` (v31), and `entity_relation` plus document status/visibility/path/legacy-parent migration (v32); startup reconciliation upgrades both mainline v16/v17 and Agent Channel v24 databases.
- `POST /api/v1/repo-docs/sync` triggers one repository docs tick on demand when a repo is configured. Requires a Bearer PAT; only `admin` and `owner` are allowed (other roles `403 forbidden`), missing/invalid tokens answer `401 identity/unauthorized`, an unconfigured server answers `404 repo_docs_not_enabled`, and a tick already in flight answers `409 sync_in_progress`. Success returns `{ "ok": true, "value": RepoSyncReport }`. The endpoint is a control-plane route outside the controller endpoint parity list.
- `GET /healthz` answers `{ "ok": true }`.

Status codes: `401` missing/invalid/revoked token; `400` unparseable JSON body; `404` unknown endpoint; `405` wrong HTTP method; `413` oversized body. After authentication, argument validation happens before authorization and before any domain function; unknown fields are rejected. Non-empty personal token scopes narrow the role's allowed actions through `decideRequest({ role, scopes, action })`; denied envelopes keep `remote-access/denied` with `details.action` and `details.reason` (`deny` or `scope`).

## Limits

- `/api/*` business endpoints and `/api/v1/agent-worker` accept only personal access tokens; `/matter/auth/*` and `/mcp` additionally accept browser Cookie sessions with CSRF for writes; `/api/v1/agent-register` is anonymous by design and consumed once by a hashed registration code.
- One organization (workspace) per server process; one database writer per process enforced by a `.server-lock` file beside the database.
- No LLM, model routing, conversation storage, or DSH runtime dependency lives in this package.

## Model Experience

#### What the model sees

When an MCP client calls `tools/list` or `tools/call`, the service returns the tool names, descriptions, JSON Schemas and error messages owned by `@matter/mcp`. The HTTP JSON API itself exposes no model-facing text.

#### Token effect

None. The server adds no prompt text or tool schemas of its own; MCP tool schemas are returned only when a client asks for them.

#### KV Cache effect

None. The service makes no model requests and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Password/session/cookie routes and the optional OIDC flow are served by `@matter/auth-host/routes` within this process; external OIDC IdP credentials and real two-machine browser validation remain deployment tasks.
- One organization (workspace) per process; no multi-organization routing or pagination beyond the controller contracts.
- MCP HTTP has no server-initiated streams, session resumption or batch requests; `GET /mcp` is refused.
- The service serves concrete-address HTTP; HTTPS / TLS termination, Tailscale domains and reverse-proxy configuration belong to the deployment. Cookie `Secure` follows the hosting webserver protocol.
- Admin commands remain offline and refuse to write while a live server holds the lock; routine organization, member, team and token management uses the online `matterIdentity/*` / `matterTeams/*` endpoints.
- Identity administration writes and their `activity` audit rows are adjacent transactions; member UI lives in `@matter/ui-matter` and the OC plugin.
