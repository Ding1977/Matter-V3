# @dsh/llm-controller

## Summary

Read facade for the LLM settings surface. It joins the catalog bus and accounting service into provider cards, model rows with the current quote, the selector projection, balances, usage series, and a dashboard with price state. It only projects existing services; it does not compute costs, convert currencies, or filter models.

## Model Experience

#### What the model sees

Nothing. This is a host-side read model.

#### Token effect

None.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- The facade returns in-process objects; a remote transport is an assembly concern.
- Provider cards use the current month from the controller clock; a historical month needs an explicit parameter.
- Dashboard price state covers books that exist; models without a book have no quote.
