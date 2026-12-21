# @matter/matter-http-client

## Summary

HTTP JSON client and envelope types for the standalone Matter data service: posts named arguments to `/api/<namespace>/<method>` with a bearer personal token, unwraps `{ ok, value }` / `{ ok, error }`, and exposes `MatterRemoteError` and `AsyncBackend<T>` for controller adapters.

## Contract

- Calls `POST <baseUrl>/api/<namespace>/<method>` with `{ "args": { ... } }` and `Authorization: Bearer <PAT>`.
- Unwraps the service envelope `{ ok: true, value }` / `{ ok: false, error: { code, message, details? } }`.
- Missing tokens, transport failures and malformed answers raise `MatterRemoteError`; domain failures keep the service's `code`, `message` and `details`.
- The token source is read before every request so rotating or revoking a token never needs a new client.

## Usage

```ts
import { createMatterHttpClient } from "@matter/matter-http-client"

const client = createMatterHttpClient({ baseUrl: "http://192.168.3.153:3211", token: () => process.env.MATTER_TOKEN })
const issues = await client.call("matterIssues/list", {})
```

`request()` exposes an authenticated fetch response for streaming consumers such as the SSE event adapter; `baseUrl` is the normalized service origin.

## Model Experience

#### What the model sees

Nothing from this package. It is a transport client used by controller adapters.

#### Token effect

None. It carries no prompt text, tool definition, or model-facing schema.

#### KV Cache effect

None. It emits no request content and does not affect message ordering or cache markers.

## Known Limitations and Deferred Work

- Only the JSON response envelope and streaming `request()` are exposed; no retry/backoff policy is built in.
- Timeouts apply to unary calls via `AbortSignal.timeout`; streaming callers must supply their own cancellation signal.
- No batch or multiplexed transport; one fetch per endpoint call.
