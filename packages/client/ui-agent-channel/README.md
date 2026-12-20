# @matter/ui-agent-channel

## Summary

DSH client bundle exposing an **Agent Channels** central panel and sidebar icon. The panel is a configured cross-origin-capable iframe shell for the authenticated `GET /channels` reference page served by Matter HTTP(S). It stores no channel truth, executes no SQL and never receives a PAT in plugin code; the reference frame asks the user for a PAT and keeps it only in its own `sessionStorage`.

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

The browser entry `src/client/index.ts` declares `inject = ["slots"]`, registers `main` key `agent-channels` and `sidebar.panellist` id `agent-channels` at order 6, and renders `ChannelPanel` from `src/client/ChannelPanel.tsx`. The component resolves the Host-injected URL and embeds the reference frame with the title `Agent Channels authenticated reference panel`. The frame owns only display and manual PAT entry; reads and actions go to Matter's authenticated GET read model and `matter_channel` MCP actions.

## Model Experience

No model prompts, tools or context are added. This is a human UI bundle.

## Known Limitations

- The panel is an iframe integration around the reference HTML, not native React channel components, a Matter Remote subscription or automatic wake UI. It polls/refetches on manual actions and requires a manually entered PAT.
- The DSH bundle does not proxy Matter HTTP, provision a certificate or store an SSO session. The configured URL must be network-reachable and trusted inside the WebView; a loopback bridge to an SSH tunnel is a deployment workaround, not a public TLS solution.
- Desktop acceptance includes both an isolated DSH web profile in Chromium and a clean isolated profile launched by the packaged `DeepSeek Harness.app` Electron window (`dsh-app://app/`). The latter verified the sidebar entry, Electron out-of-process iframe `http://127.0.0.1:17444/channels`, manual owner PAT entry, channel list/detail, pause/resume, ordinary message, queued request and manual cancel (`DSP-28 canceled attempt 0`). The PAT remained only in the iframe `sessionStorage`; no SSO or native React/Remote component exists. Installing into the user's daily profile and trusting a cross-origin certificate without a loopback bridge are not automated by this package.
