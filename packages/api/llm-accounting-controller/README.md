# @matter/llm-accounting-controller

## Summary

Write facade for the LLM settings surface: provider soft-disable, overlay edits, serving mode and serving apply, accounts, price books, upstream price refresh, FX, plans, price source cursors, usage writes, and balance refresh. Serving apply uses the pure `@matter/llm-serving` plan, so the controller does not invent a second set of shortcuts.

## Model Experience

#### What the model sees

Nothing. This is a host-side write model.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The facade has no transport; a remote surface is an assembly concern.
- Promotion editing is not exposed yet; books can be replaced wholesale.
- Balance refresh requires the caller to provide adapters, credentials, and a clock.
