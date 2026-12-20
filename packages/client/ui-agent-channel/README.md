# @matter/ui-agent-channel

## Summary

DSH client bundle exposing a native **Agent Channels** React panel and sidebar icon. The component talks directly to Matter HTTP(S) read models, `matter_channel` actions and a `text/event-stream` of participant-scoped channel summaries; it does not use an iframe, SQL, browser storage or an embedded PAT. The operator enters a PAT into a password field held only in component memory for the current mount, so SSO is not yet provided.

## Use this package

1. Build the Host and browser bundles with `pnpm --filter @matter/ui-agent-channel build`.
2. Add the package directory as a `link:` dependency and append `@matter/ui-agent-channel` to the profile's `dsh.profile.bundles`, or install it with the DSH plugin command for an isolated profile.
3. Configure the non-secret Matter endpoint in the profile patch under id `ui-agent-channel`:

   ```yaml
   - id: ui-agent-channel
     name: '@matter/ui-agent-channel'
     config:
       panelUrl: 'https://matter.example.test/channels'
   ```

   The default `/channels` stays on the DSH origin and therefore only works when a reverse proxy or Host serves that route there. A separately deployed Matter Host normally needs an absolute `http://` or `https://` URL; its certificate must already be trusted by the desktop WebView. `http://127.0.0.1:<port>/channels` can front a local authenticated TLS tunnel during staged deployment.

## Understand the implementation

The Host entry `src/index.ts` validates `Config.panelUrl` with `@deepseek-ai/schemastery`, allows only relative same-origin paths or credential-free HTTP(S) URLs, and injects that non-secret value into the browser index as a base64 `__MATTER_UI_AGENT_CHANNEL_CONFIG__` global through DSH's `webserver/index-inject` event. Invalid or unsafe URLs fall back to `/channels`.

The browser entry `src/client/index.ts` declares `inject = ["slots"]`, registers `main` key `agent-channels` and `sidebar.panellist` id `agent-channels` at order 6, and renders native `ChannelPanel` from `src/client/ChannelPanel.tsx`. The component derives the Matter API origin from Host-injected `apiBaseUrl`/`panelUrl` or same-origin DSH, authenticates API calls with the in-memory PAT, loads channels/detail/messages, exposes send/request/pause/resume/cancel/retry and subscribes via authenticated fetch-stream to `GET /api/v1/agent-channels/events`; each visible channel summary increments a revision that reloads read models across connected clients. The API server must allow the packaged/DSH origin (CORS) or be reached through a same-origin reverse proxy. `MatterHttpOptions.allowedOrigins` supports exact origin allowlisting (and explicit `"*"`) with preflight for `Authorization, Content-Type, Accept` and no cookies; SSE requires PAT scope `channel.read`. `channel-stream.ts` handles reconnect with exponential backoff from the last received `seq`; 401/403 are fatal. Backend live tests cover two simultaneous participants, nonparticipant/private-channel filtering and dropped-reader resume; pure client tests cover reconnect and 401 behavior. The API server The legacy `/channels` reference HTML/iframe remains available separately and is no longer what `ChannelPanel` renders.

## Model Experience

No model prompts, tools or context are added. This is a human UI bundle.

## Known Limitations

- The panel is native React but still authenticates with a manually entered PAT held only in component memory; it is not SSO and does not survive remount. Cross-origin deployments need CORS or a reverse proxy that preserves SSE streaming (`text/event-stream`, no buffering); the staging loopback bridge is not a production trust solution.
- The new native React/SSE panel passed an isolated packaged `DeepSeek Harness.app` Electron walkthrough (`dsh-app://app/`, zero iframes) through a temporary CORS-enabled streaming loopback bridge: in-memory PAT entry, channel list + live SSE status, CHN-1 detail, pause/resume persisted, send message reflected by SSE. Automated backend two-reader/resume/filter/CORS tests and pure reconnect tests pass; a second real browser window simultaneously observing the Electron sender is still not automated.
