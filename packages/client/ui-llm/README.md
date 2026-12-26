# @matter/ui-llm

## Summary

Pure view models and the product Models settings extension. It renders a provider selector, model table, and account tab with billing, plan, quota rings, usage chart, and heatmap. It reads and writes through `ModelsSectionSource`; without an injected source it uses the local admin endpoint at `http://127.0.0.1:4319` (`pnpm run desktop:live`). It performs no filtering beyond model search and never computes cost or currency.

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
- Styling reads the shell's `--dsw-*` tokens only; rendering outside the shell needs its theme stylesheet. `tests/tokens.spec.ts` keeps colors, font roles, pill radii, and the stylesheet class set on contract.
- The client section reads and writes through `ModelsSectionSource`; the host assembly must provide a remote adapter over `LlmController` / `LlmAccountingController`.
- The default HTTP source targets the local admin endpoint; a production remote namespace is still a follow-up.
- The account tab is read-only for prices and activity; editing stays on the host facade. When `llm-controller-host` is disabled (the desktop/web gateway cutover), this section's account tab has no data; usage, balances and costs are viewed in the separate 「模型网关」 panel from `@matter/ui-gateway` instead.
- Provider cards show the latest balance rows but do not reconcile them with usage.
