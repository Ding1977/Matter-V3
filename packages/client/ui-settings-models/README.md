# @dsh/ui-settings-models

## Summary

Pure view models plus the real client section for the model settings page. The view models format provider cards, model rows, balances, prices, and warnings; the client entry registers `settings.section#models` (order 10) and renders a responsive provider selector, model table, account, price/activity, and usage tabs. It reads and writes through `ModelsSectionSource`; without an injected source it uses the local admin endpoint at `http://127.0.0.1:4319` (`pnpm run desktop:live`). It performs no filtering beyond model search and never computes cost or currency.

The client half is bundled to `lib/client.js` as a `window.__ModuleLoader__.load` module for the DSH desktop shell; `./client` exports that file.

## Model Experience

#### What the model sees

Nothing. This is a display model for the settings surface.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Formatting uses `Intl.NumberFormat` with `zh-CN`; another locale needs an injected formatter.
- The client section reads and writes through `ModelsSectionSource`; the host assembly must provide a remote adapter over `LlmController` / `LlmAccountingController`.
- The default HTTP source targets the local admin endpoint; a production remote namespace is still a follow-up.
- The price/activity tab is read-only in the client so far; editing stays on the host facade.
- Provider cards show the latest balance rows but do not reconcile them with usage.
