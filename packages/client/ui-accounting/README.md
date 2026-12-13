# @matter/ui-accounting

## Summary

Pure view models for the accounting page: month totals, a 364-day heatmap, per-provider usage rows, and the current price timeline. The backend supplies usage, balances, and price state; this package formats numbers and maps token counts to heatmap intensity. It performs no cost math, currency conversion, or cache-rate calculation.

## Model Experience

#### What the model sees

Nothing. This is a display model for the accounting surface.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Formatting is fixed to `zh-CN`; another locale needs an injected formatter.
- Heatmap intensity is a presentation mapping, not a business metric.
- Balances are rendered by the settings package; this package focuses on usage and prices.
