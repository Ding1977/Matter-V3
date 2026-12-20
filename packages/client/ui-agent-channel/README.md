# @matter/ui-agent-channel

## Summary

DSH client bundle exposing a native **Agent Channels** React panel and sidebar icon. The component talks directly to Matter HTTP(S) read models, `matter_channel` actions and a participant-scoped `text/event-stream`; it uses no iframe, SQL or browser storage. Authentication has two explicit modes:

- **Matter account session** (preferred, enabled only when the API shares the panel's hostname): login through the existing `@matter/auth-host` routes. The browser holds `matter_session` as an HttpOnly, `SameSite=Lax` cookie that JavaScript never reads. Writes echo the readable `matter_csrf` cookie in `x-matter-csrf`; every request uses `credentials: "include"`.
- **PAT (staged fallback)**: an operator-entered token lives only in component memory and is sent as `Authorization: Bearer` with cookies omitted. This remains the only usable mode for the cross-host packaged `dsh-app://app` renderer and the loopback staging edge.

The account session is Matter's own credential login, not external SSO/OIDC or a Matter Remote gateway. Tailscale and a formal trusted HTTPS deployment remain separate deployment work.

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

   The default `/channels` stays on the DSH origin. A separately deployed Matter Host needs a credential-free HTTP(S) URL whose certificate is already trusted by the WebView. For account-session mode the page and API must have the same hostname (ports may differ); otherwise the panel deliberately disables that mode.

## Understand the implementation

The Host entry `src/index.ts` validates `Config.panelUrl` with `@deepseek-ai/schemastery`, allows only relative same-origin paths or credential-free HTTP(S) URLs, and injects only that non-secret value into the browser index as a base64 `__MATTER_UI_AGENT_CHANNEL_CONFIG__` global. Invalid or unsafe URLs fall back to `/channels`.

`src/client/index.ts` declares `inject = ["slots"]`, registers `main` key `agent-channels` and `sidebar.panellist` id `agent-channels` at order 6, and renders `ChannelPanel`. `ChannelPanel.tsx` derives the Matter origin, loads channels/detail/messages, exposes send/request/pause/resume/cancel/retry and webhook dead-letter replay, and reloads read models when SSE events arrive. `channel-auth.ts` owns the two transports; `channel-stream.ts` reconnects with exponential backoff from the last received `seq`, and treats 401/403 as fatal.

On mount or a return to session mode, `fetchMatterSessionUser` probes `GET /matter/auth/me` with credentials. Login submits email/password to `POST /matter/auth/login`; the password stays only in React state for that request and is cleared in `finally`, while the server-issued HttpOnly cookie remains browser-owned. The panel stores only `{kind: "session"}` and the non-secret `/me` user descriptor in memory; it reads `matter_csrf` per write and never adds `Authorization` in session mode. A session 401 clears local authenticated UI and prompts login. Logout posts the CSRF header, clears local channel state, and relies on auth-host to revoke the server session and expire both cookies. A missing CSRF cookie is not bypassed with PAT; the 403 is reported.

`channel-stream.ts` accepts the same `ChannelAuth` discriminated union. It uses `credentials: "include"` and no `Authorization` header for sessions, or `Authorization: Bearer` and `credentials: "omit"` for PAT. Pure tests cover framing, reconnect/resume, fatal 401 and header/credential separation. Backend HTTP tests cover participant-only fan-out, dropped-reader resume, cookie login/CSRF/logout, CORS credentials and Worker RPC refusing cookie sessions.

The persisted staging path is loopback HTTP (`scripts/agent-channel/edge-proxy.mjs`, Air LaunchAgent `local.matter.agent-channel.edge-proxy`) forwarding Bearer calls through the SSH tunnel to the self-signed Host. That edge forwards only Authorization/Content-Type/Accept, does not relay cookies or `Set-Cookie`, and is not a session-mode proxy. Production Host CORS currently allows only `dsh-app://app`; a verified session deployment needs a same-host page/API with HTTPS, an exact allowed origin, and deployment-owned cookie/TLS trust.

### Verified behavior

- **Real browser through the packaged runtime:** an isolated clean `DeepSeek Harness.app` runtime served its DSH Web UI on `http://127.0.0.1:50367`; a temporary loopback Matter HTTP fixture on `http://127.0.0.1:17445` allowed exactly that origin. Headless Google Chrome opened the DSH URL, showed the native React panel with zero iframes, and logged in through the form. Chrome reported `matter_session` as `HttpOnly=true`, `SameSite=Lax`, path `/`, with a non-empty value; `matter_csrf` was readable. `document.cookie` contained CSRF but not `matter_session`. The UI loaded `CHN-1` and messages. An independent Node login with its own cookie/CSRF posted a third message; the browser DOM received it over credentialed SSE without refresh. Clicking pause produced a CSRF-authenticated `POST /mcp` (200), and the following cookie-authenticated detail refresh rendered the paused state. Clicking logout produced 200, both cookies disappeared from Chrome's store, and the captured old session cookie returned HTTP 401. Network summary included credentialed `GET /api/v1/agent-channels/events -> 200`, `POST /mcp -> 200`, and login/logout preflights `204`.
- **Packaged custom-scheme renderer remains PAT-only:** the same isolated packaged Electron process at `dsh-app://app/` showed native React with zero iframes, disabled `Matter 账号登录`, enabled `PAT（暂存）`, the explanatory cross-host notice, a password input and no session fetch/SSE. Its origin (`app`) cannot read cookies set for host `127.0.0.1`; this is an explicit boundary, not a secure-session deployment.
- **Webhook management:** `WebhookManagement` is a native React component listing subscriptions and deliveries with per-attempt HTTP/error state. Only `dead` rows expose replay, invoking `onReplay(deliveryId)`. React/jsdom and a separate packaged-Electron raw-CDP click-through cover the control; JSON delivery transitions and SSE wakeups carry identifiers/status metadata without message bodies or signing secrets.
- **Automated client coverage:** `apply.spec.ts` covers slot registration, injected config and `WebhookManagement`; `channel-auth.spec.ts` covers cookie parsing, same-host gating, PAT/session request separation, login/me/logout errors and missing-CSRF refusal; `session-panel.spec.tsx` drives the React panel's login, reads/SSE, CSRF success/refusal, logout, invalid-credential cleanup and cross-host PAT fallback. These are jsdom transport/UI tests except where explicitly listed as real-browser or packaged evidence.

## Known Limitations

- Account login is first-party Matter email/password through auth-host; there is no external SSO/OIDC provider flow, Matter Remote/typert gateway integration or PAT-to-session exchange. A valid existing browser session is discovered by `/me`.
- Session mode requires a same-host page and API reachable without mixed-content/third-party cookie blocking. The actual browser proof used plain loopback HTTP, where Chrome correctly marked the cookie non-`Secure`. HTTPS `Secure` cookies through a trusted Tailscale/reverse-proxy deployment, cross-machine account login, session expiry/refresh UX and cookie rotation/revocation under reboot have not been verified. `SameSite=Lax` rules out relying on cross-site packaged or third-party cookies.
- Cross-host deployments fall back to manual in-memory PAT. That token does not survive remount; this is a staged authentication path, not SSO. No credential belongs in localStorage, sessionStorage, URLs, injected config or logs.
- Account-session mode needs credentialed CORS (`Allow-Credentials: true`, no wildcard) when ports differ, and the existing persistent edge proxy is not upgraded for that flow. SSE still needs an unbuffered proxy. The production self-signed + SSH tunnel + loopback edge path is unchanged and is not formal network trust.
- The panel supports message/request send, pause/resume, cancel/retry and webhook dead-letter replay. It has no subscription registration/deletion form, auto-disable, replay throttling, multi-dispatcher leader election, multi-currency/missing-cost handling, human interaction approval or unattended whole-machine recovery. The Agent Note remains `proposed`.
