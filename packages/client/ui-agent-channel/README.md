# @matter/ui-agent-channel

## Summary

Matter/DSH desktop client bundle exposing an **Agent Channels** central panel and sidebar icon. The panel is a thin same-origin shell embedding the authenticated `/channels` reference HTML served by Matter HTTP; it stores no truth, executes no SQL, and receives no PAT in plugin code. The reference frame still asks the user for a PAT stored only in its own `sessionStorage`.

## Use this package

Build with `pnpm --filter @matter/ui-agent-channel build`; install the directory as a Cordis/DSH bundle in a profile that mounts Matter HTTP. Opening the sidebar entry loads the iframe from `/channels` on the same host.

## Understand the implementation

`src/client/index.ts` registers `main` key `agent-channels` and `sidebar.panellist` id `agent-channels` through DSH slots. `src/client/ChannelPanel.tsx` renders the iframe. Host `src/index.ts` is inert. No generated tokens or storage adapters live here.

## Model Experience

No model prompts or tools are added. UI only.

## Known Limitations

- Reference iframe integration, not native React channel components or Matter Remote client data; requires the Matter HTTP route on the same origin and a manually entered PAT.
- Not yet installed into the running DSH Desktop profile or tested inside the desktop WebView; only jsdom component/registration tests and separate browser test of `/channels`.
