# @matter/matter-server

## Summary

Standalone Matter data service: one Node process owns one SQLite file and exposes `POST /api/<namespace>/<method>` JSON endpoints mirroring the controllers, `GET /api/v1/events?since=N` SSE frames, `POST /mcp` MCP JSON-RPC tools, and `GET /healthz`, authenticated by bearer personal tokens with no DSH or LLM dependency.

## Commands

```sh
matter-server [--host <ip>] [--port 3211] [--db <file>] [--workspace <id>]
matter-server admin bootstrap --db <file> --email <email> --name <name> [--workspace <id>]
matter-server admin member add --db <file> --workspace <id> --email <email> --name <name> --role viewer|member|admin|owner
matter-server admin token issue --db <file> --workspace <id> --login <email> [--name <label>]
matter-server admin token revoke --db <file> --workspace <id> --login <email> --token-id <id>
```

Run `pnpm exec tsx packages/api/matter-server/src/cli.ts …` from the repository, or build the package and run `node --experimental-transform-types packages/api/matter-server/lib/cli.js …`. Defaults: `--host 127.0.0.1`, `--port 3211`, `--db ~/.dsh-matter-v3/data/matter.sqlite`, `--workspace default`. `--host` accepts one concrete address and rejects wildcard binds. Admin commands refuse to run while a live server holds the database lock.

## Endpoints

- `POST /api/<namespace>/<method>` with `Authorization: Bearer <PAT>` and body `{ "args": { ... } }`. The method set mirrors every controller `@Remote` surface except the streaming `matterEvents/follow`, which is served by SSE. Responses use `{ ok: true, value }` or `{ ok: false, error: { code, message, details? } }`; authenticated domain/permission/argument failures return HTTP 200 with the error code in the envelope.
- `GET /api/v1/events?since=N` streams outbox frames as SSE with the same `seq`/`reset` semantics as the realtime controller. Accepts a Bearer PAT.
- `POST /mcp` serves MCP JSON-RPC over HTTP (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`) with the six tools from `@matter/mcp`; accepts a Bearer PAT and answers missing/invalid tokens with HTTP 401.
- `GET /healthz` answers `{ "ok": true }`.

Status codes: `401` missing/invalid/revoked token; `400` unparseable JSON body; `404` unknown endpoint; `405` wrong HTTP method; `413` oversized body. After authentication, argument validation happens before authorization and before any domain function; unknown fields are rejected.

## Limits

- Only personal access tokens authenticate requests; there is no browser login page or cookie flow in this service.
- One workspace per server process; one database writer per process enforced by a `.server-lock` file beside the database.
- No LLM, model routing, conversation storage, or DSH runtime dependency lives in this package.

## Model Experience

#### What the model sees

When an MCP client calls `tools/list` or `tools/call`, the service returns the tool names, descriptions, JSON Schemas and error messages owned by `@matter/mcp`. The HTTP JSON API itself exposes no model-facing text.

#### Token effect

None. The server adds no prompt text or tool schemas of its own; MCP tool schemas are returned only when a client asks for them.

#### KV Cache effect

None. The service makes no model requests and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Only personal access tokens authenticate requests; browser login pages and session-cookie routes are not served.
- One workspace per process; no multi-workspace routing or pagination beyond the controller contracts.
- MCP HTTP has no server-initiated streams, session resumption or batch requests; `GET /mcp` is refused.
- No TLS termination, reverse-proxy support or multi-instance coordination; plain HTTP is for trusted LAN deployments only.
- Admin commands are offline only and refuse to write while a live server holds the lock.
