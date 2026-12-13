# Module graph

> Generated from package manifests; do not edit.

```mermaid
graph LR
  _dsh_llm_accounting["@dsh/llm-accounting"]
  _dsh_llm_accounting_controller["@dsh/llm-accounting-controller"]
  _dsh_llm_balance["@dsh/llm-balance"]
  _dsh_llm_catalog["@dsh/llm-catalog"]
  _dsh_llm_catalog_kit["@dsh/llm-catalog-kit"]
  _dsh_llm_controller["@dsh/llm-controller"]
  _dsh_llm_e2e["@dsh/llm-e2e"]
  _dsh_llm_ledger["@dsh/llm-ledger"]
  _dsh_llm_pi_ai["@dsh/llm-pi-ai"]
  _dsh_llm_price_modelsdev["@dsh/llm-price-modelsdev"]
  _dsh_llm_price_upstream["@dsh/llm-price-upstream"]
  _dsh_llm_pricing["@dsh/llm-pricing"]
  _dsh_llm_serving["@dsh/llm-serving"]
  _dsh_llm_source_pi_ai["@dsh/llm-source-pi-ai"]
  _dsh_ui_accounting["@dsh/ui-accounting"]
  _dsh_ui_settings_models["@dsh/ui-settings-models"]
  _matter_llm_agent["@matter/llm-agent"]
  _matter_llm_agent_host["@matter/llm-agent-host"]
  _matter_llm_agent_qoder["@matter/llm-agent-qoder"]
  _matter_llm_agent_trae["@matter/llm-agent-trae"]
  _matter_llm_agent_workbuddy["@matter/llm-agent-workbuddy"]
  _dsh_llm_accounting_controller --> _dsh_llm_pricing
  _dsh_llm_accounting_controller --> _dsh_llm_catalog
  _dsh_llm_accounting_controller --> _dsh_llm_accounting
  _dsh_llm_accounting_controller --> _dsh_llm_ledger
  _dsh_llm_accounting_controller --> _dsh_llm_balance
  _dsh_llm_accounting_controller --> _dsh_llm_serving
  _dsh_llm_accounting_controller --> _dsh_llm_catalog_kit
  _dsh_llm_controller --> _dsh_llm_accounting
  _dsh_llm_controller --> _dsh_llm_accounting_controller
  _dsh_llm_controller --> _dsh_llm_balance
  _dsh_llm_controller --> _dsh_llm_catalog
  _dsh_llm_controller --> _dsh_llm_ledger
  _dsh_llm_controller --> _dsh_llm_pricing
  _dsh_llm_controller --> _dsh_llm_catalog_kit
  _dsh_ui_accounting --> _dsh_llm_controller
  _dsh_ui_accounting --> _dsh_llm_ledger
  _dsh_ui_settings_models --> _dsh_llm_controller
  _dsh_ui_settings_models --> _dsh_llm_ledger
  _dsh_llm_accounting --> _dsh_llm_catalog_kit
  _dsh_llm_accounting --> _dsh_llm_pricing
  _dsh_llm_accounting --> _dsh_llm_ledger
  _dsh_llm_accounting --> _dsh_llm_balance
  _matter_llm_agent_host --> _matter_llm_agent
  _matter_llm_agent_host --> _matter_llm_agent_qoder
  _matter_llm_agent_host --> _matter_llm_agent_trae
  _matter_llm_agent_host --> _matter_llm_agent_workbuddy
  _matter_llm_agent_qoder --> _matter_llm_agent
  _matter_llm_agent_trae --> _matter_llm_agent
  _matter_llm_agent_workbuddy --> _matter_llm_agent
  _dsh_llm_catalog --> _dsh_llm_catalog_kit
  _dsh_llm_ledger --> _dsh_llm_catalog_kit
  _dsh_llm_pi_ai --> _dsh_llm_catalog_kit
  _dsh_llm_price_modelsdev --> _dsh_llm_pricing
  _dsh_llm_price_upstream --> _dsh_llm_pricing
  _dsh_llm_source_pi_ai --> _dsh_llm_catalog_kit
```
