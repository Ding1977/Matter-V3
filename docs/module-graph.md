# Module graph

> Generated from package manifests; do not edit.

```mermaid
graph LR
  _dsh_ui_appearance["@dsh/ui-appearance"]
  _matter_llm_accounting["@matter/llm-accounting"]
  _matter_llm_accounting_controller["@matter/llm-accounting-controller"]
  _matter_llm_agent["@matter/llm-agent"]
  _matter_llm_agent_host["@matter/llm-agent-host"]
  _matter_llm_agent_qoder["@matter/llm-agent-qoder"]
  _matter_llm_agent_trae["@matter/llm-agent-trae"]
  _matter_llm_agent_workbuddy["@matter/llm-agent-workbuddy"]
  _matter_llm_balance["@matter/llm-balance"]
  _matter_llm_catalog["@matter/llm-catalog"]
  _matter_llm_catalog_kit["@matter/llm-catalog-kit"]
  _matter_llm_controller["@matter/llm-controller"]
  _matter_llm_e2e["@matter/llm-e2e"]
  _matter_llm_ledger["@matter/llm-ledger"]
  _matter_llm_price_modelsdev["@matter/llm-price-modelsdev"]
  _matter_llm_price_upstream["@matter/llm-price-upstream"]
  _matter_llm_pricing["@matter/llm-pricing"]
  _matter_llm_serving["@matter/llm-serving"]
  _matter_ui_accounting["@matter/ui-accounting"]
  _matter_ui_settings_models["@matter/ui-settings-models"]
  _matter_llm_accounting_controller --> _matter_llm_pricing
  _matter_llm_accounting_controller --> _matter_llm_catalog
  _matter_llm_accounting_controller --> _matter_llm_accounting
  _matter_llm_accounting_controller --> _matter_llm_ledger
  _matter_llm_accounting_controller --> _matter_llm_balance
  _matter_llm_accounting_controller --> _matter_llm_serving
  _matter_llm_accounting_controller --> _matter_llm_catalog_kit
  _matter_llm_controller --> _matter_llm_accounting
  _matter_llm_controller --> _matter_llm_accounting_controller
  _matter_llm_controller --> _matter_llm_balance
  _matter_llm_controller --> _matter_llm_catalog
  _matter_llm_controller --> _matter_llm_ledger
  _matter_llm_controller --> _matter_llm_pricing
  _matter_llm_controller --> _matter_llm_catalog_kit
  _matter_ui_accounting --> _matter_llm_controller
  _matter_ui_accounting --> _matter_llm_ledger
  _matter_ui_settings_models --> _matter_llm_controller
  _matter_ui_settings_models --> _matter_llm_ledger
  _matter_llm_accounting --> _matter_llm_catalog_kit
  _matter_llm_accounting --> _matter_llm_pricing
  _matter_llm_accounting --> _matter_llm_ledger
  _matter_llm_accounting --> _matter_llm_balance
  _matter_llm_agent_host --> _matter_llm_agent
  _matter_llm_agent_host --> _matter_llm_agent_qoder
  _matter_llm_agent_host --> _matter_llm_agent_trae
  _matter_llm_agent_host --> _matter_llm_agent_workbuddy
  _matter_llm_agent_qoder --> _matter_llm_agent
  _matter_llm_agent_trae --> _matter_llm_agent
  _matter_llm_agent_workbuddy --> _matter_llm_agent
  _matter_llm_catalog --> _matter_llm_catalog_kit
  _matter_llm_ledger --> _matter_llm_catalog_kit
  _matter_llm_price_modelsdev --> _matter_llm_pricing
  _matter_llm_price_upstream --> _matter_llm_pricing
```
