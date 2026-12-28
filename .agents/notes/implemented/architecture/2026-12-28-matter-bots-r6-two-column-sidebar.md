# Agent Note: Matter Bots R6 — two-column sidebar fork, public-slot Bots client, and official fallback

Status: implemented

## Problem

R5 deleted the self-built room UI and left two navigation surfaces: the official one-column `ui-sidebar` rows (`dsh-bots` panellist entry) and the legacy self-built Matter sidebar shell (`src/client/shell/*`, `primitives/*`, `sidebar.css`, `qt-sidebar` disabled patch). The owner asked for an Orca-style two-column left navigation (56px rail + 224px list column) with all official entries folded in, using DSH slot/token discipline instead of maintaining a second shell next to the official one. rc.1's public `sidebar.panellist` renders one column and `sidebar.workspaces` is a single seat, so two columns cannot be produced from public slots alone; a bundle patch cannot rename the official row (`name` is a guard in `applyPatches`) and profile-scope same-name shadow loses to installation scope.

## Decision

- **Decision A (owner, 2026-12-28, item 139)**: keep `cordis.patch.yml` touching `ui-sidebar` to *disable* the official row (`disabled: !!js "process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'"`) and `insert` a local fork row with a new id/package/ModuleLoader id (`ui-sidebar-two-column`, `@matter/ui-sidebar-two-column`, `plugins/dsh-bots/fork/ui-sidebar/`, included in `build.mjs` and package `files`). Default is `two-column`; `DSH_BOTS_SIDEBAR_SHELL=official` restores the official one-column row and disables the fork. The fork keeps the official `sidebar.*` children declarations, registers the same `sidebar`/`shell.leading` occupant contract, and adds the fork-only keyed child `sidebar.rail.list` so the Bots client can fill the right column for its rail entry without claiming the `sidebar` slot.
- **Bots client on public slots only**: `src/client/index.tsx` registers `sidebar.panellist` (`dsh-bots`, order 12), `sidebar.panellist.trailing` (same id), `main` keyed `dsh-bots`, `sidebar.rail.list` keyed `dsh-bots` (right-column Bots list), the locale dictionary, and the read-only ISS `dsh-bots/workers` block through ui-matter's `matterDetailBlocks`. It never registers `sidebar` or `shell.leading`. `shell/*`, `primitives/*`, `sidebar.css`, `sidebar-model.ts`, the `SIDEBAR_CHILDREN` contract, duplicate panel factories, and the `dsh-bots-groups` entry are deleted. Workspace components use CSS Modules (`BotsWorkspace.module.css`), token variables, and the official `dsh-client-ui-primitives/client` baseline (`Modal`, `Switch`, `Menu`, `Tooltip`, `Toast`, `Icon*`); `CreateBotDialog` and the Bot detail dialog (dialog mode) use the official `Modal` (focus trap, Escape, focus return).
- **Build boundary**: `scripts/build.mjs` allows only `@deepseek-ai/dsh-client-ui-primitives/client` among official client packages and compiles `*.module.css` with a per-file six-character class scope and `meta().stylesheets`, mirroring the official bundle shape. The fork bundle is built by the same rules from `fork/ui-sidebar/scripts/build.mjs`; the official data.
- **Config**: `Config.ui.sidebarShell` narrows to `two-column | official` (default `two-column`); `SidebarShellMode`/`sidebarShellDefault` follow the same env var. The Host bundle patch owns which sidebar row loads; the browser-synced Client config mirrors the mode but cannot load or unload official rows (a documented limitation, not a bug).
- **Retention and observability**: `BotAutomations.runCleanup` now also prunes `bot_events` older than `retention.eventsDays` (90 default) and reports `botEventsDeleted`; `worker_runs`, sent/dead outbox and idempotency keys keep their existing windows. Usage truth remains the host-only `dsh-bots-usage` session projection (no new ledger); the client Bots store keeps change-stream + focus/visibility refresh, with no 30s polling.

## Alternatives considered

- **B: stay on the official one-column sidebar** — rejected by the owner: it does not deliver the two-column redesign.
- **Profile-local same-name package shadow or patch `name` override** — rejected: both are blocked in rc.1 (installation-scope precedence; `applyPatches` name guard skips mismatched patches).
- **Keep the self-built shell as an opt-in theme** — rejected: two navigation surfaces drift from official slot/token/locale updates.

## Consequences

- One sidebar at runtime: either the fork (two-column) or the official row (one-column fallback). The official `sidebar` occupant contract, `usePanelInfo`/`selectPanel`, `main` keyed panels, collapse/drawer geometry and `sidebar.workspaces` stay shared with the official package.
- Fork maintenance is coupled to DSH `ui-sidebar` upgrades (re-integrate diffs from `fork/ui-sidebar/src/client/` on a new DSH rc); the `official` fallback is the one-switch escape hatch.
- Tests: `test/fork-ui-sidebar.test.ts`, `test/client-two-column.test.tsx`, `test/client-rail-list.test.tsx`, `test/client-entry.test.ts` (public-slot registration), `test/client-build.test.ts` (bundle boundary + both ModuleLoader ids), `test/config.test.ts`, `test/presets.test.ts` (patch rows), `test/automations.test.ts` (`bot_events` retention). Isolation evidence: `plugins/dsh-bots/audit-evidence-2026-12-28-r6/` (six screenshots + `outputs.txt` + `official` fallback), report `plugins/dsh-bots/audit-2026-12-28-r6-report.md`.
- Upstream propose: `plugins/dsh-bots/docs/upstream-propose-two-column-sidebar.md` describes the minimal `sidebar.rail.list` + two-column mode; after it lands, delete the fork and the two patch rows.
