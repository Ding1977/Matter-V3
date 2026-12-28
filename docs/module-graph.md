# Module graph

> Generated from package manifests; do not edit.

```mermaid
graph LR
  _matter_agent_channel["@matter/agent-channel"]
  _matter_agent_channel_controller["@matter/agent-channel-controller"]
  _matter_agent_channel_worker["@matter/agent-channel-worker"]
  _matter_auth_host["@matter/auth-host"]
  _matter_authorize["@matter/authorize"]
  _matter_blocks["@matter/blocks"]
  _matter_client_data["@matter/client-data"]
  _matter_comment["@matter/comment"]
  _matter_comment_controller["@matter/comment-controller"]
  _matter_document["@matter/document"]
  _matter_document_controller["@matter/document-controller"]
  _matter_events["@matter/events"]
  _matter_identity["@matter/identity"]
  _matter_identity_controller["@matter/identity-controller"]
  _matter_issue["@matter/issue"]
  _matter_issue_controller["@matter/issue-controller"]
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
  _matter_llm_gateway["@matter/llm-gateway"]
  _matter_llm_ledger["@matter/llm-ledger"]
  _matter_llm_price_modelsdev["@matter/llm-price-modelsdev"]
  _matter_llm_price_upstream["@matter/llm-price-upstream"]
  _matter_llm_pricing["@matter/llm-pricing"]
  _matter_llm_serving["@matter/llm-serving"]
  _matter_matter_http_client["@matter/matter-http-client"]
  _matter_matter_server["@matter/matter-server"]
  _matter_mcp["@matter/mcp"]
  _matter_presence["@matter/presence"]
  _matter_project["@matter/project"]
  _matter_project_controller["@matter/project-controller"]
  _matter_realtime_controller["@matter/realtime-controller"]
  _matter_references["@matter/references"]
  _matter_references_controller["@matter/references-controller"]
  _matter_repo_docs["@matter/repo-docs"]
  _matter_saved_view["@matter/saved-view"]
  _matter_storage["@matter/storage"]
  _matter_storage_sqlite["@matter/storage-sqlite"]
  _matter_sync_github["@matter/sync-github"]
  _matter_team["@matter/team"]
  _matter_team_controller["@matter/team-controller"]
  _matter_tool_issue["@matter/tool-issue"]
  _matter_tool_project["@matter/tool-project"]
  _matter_ui_agent_channel["@matter/ui-agent-channel"]
  _matter_ui_appearance["@matter/ui-appearance"]
  _matter_ui_gateway["@matter/ui-gateway"]
  _matter_ui_llm["@matter/ui-llm"]
  _matter_ui_matter["@matter/ui-matter"]
  _matter_ui_right_rail["@matter/ui-right-rail"]
  _matter_ui_workspace_hub["@matter/ui-workspace-hub"]
  _matter_vocab["@matter/vocab"]
  _matter_agent_channel --> _matter_authorize
  _matter_agent_channel --> _matter_issue
  _matter_agent_channel --> _matter_storage
  _matter_agent_channel --> _matter_vocab
  _matter_agent_channel_worker --> _matter_agent_channel
  _matter_agent_channel_worker --> _matter_storage
  _matter_mcp --> _matter_agent_channel
  _matter_mcp --> _matter_auth_host
  _matter_mcp --> _matter_authorize
  _matter_mcp --> _matter_blocks
  _matter_mcp --> _matter_comment
  _matter_mcp --> _matter_document
  _matter_mcp --> _matter_events
  _matter_mcp --> _matter_identity
  _matter_mcp --> _matter_identity_controller
  _matter_mcp --> _matter_issue
  _matter_mcp --> _matter_project
  _matter_mcp --> _matter_saved_view
  _matter_mcp --> _matter_storage
  _matter_mcp --> _matter_storage_sqlite
  _matter_mcp --> _matter_team
  _matter_mcp --> _matter_tool_issue
  _matter_mcp --> _matter_vocab
  _matter_tool_issue --> _matter_authorize
  _matter_tool_issue --> _matter_issue
  _matter_tool_issue --> _matter_storage
  _matter_tool_issue --> _matter_vocab
  _matter_tool_project --> _matter_authorize
  _matter_tool_project --> _matter_project
  _matter_tool_project --> _matter_storage
  _matter_tool_project --> _matter_vocab
  _matter_agent_channel_controller --> _matter_agent_channel
  _matter_agent_channel_controller --> _matter_authorize
  _matter_agent_channel_controller --> _matter_identity
  _matter_agent_channel_controller --> _matter_storage
  _matter_agent_channel_controller --> _matter_vocab
  _matter_comment_controller --> _matter_authorize
  _matter_comment_controller --> _matter_blocks
  _matter_comment_controller --> _matter_comment
  _matter_comment_controller --> _matter_identity
  _matter_comment_controller --> _matter_matter_http_client
  _matter_comment_controller --> _matter_storage
  _matter_comment_controller --> _matter_team
  _matter_comment_controller --> _matter_vocab
  _matter_document_controller --> _matter_authorize
  _matter_document_controller --> _matter_blocks
  _matter_document_controller --> _matter_document
  _matter_document_controller --> _matter_identity
  _matter_document_controller --> _matter_storage
  _matter_document_controller --> _matter_vocab
  _matter_document_controller --> _matter_matter_http_client
  _matter_document_controller --> _matter_team
  _matter_identity_controller --> _matter_agent_channel
  _matter_identity_controller --> _matter_authorize
  _matter_identity_controller --> _matter_identity
  _matter_identity_controller --> _matter_matter_http_client
  _matter_identity_controller --> _matter_storage
  _matter_identity_controller --> _matter_vocab
  _matter_issue_controller --> _matter_blocks
  _matter_issue_controller --> _matter_identity
  _matter_issue_controller --> _matter_issue
  _matter_issue_controller --> _matter_storage
  _matter_issue_controller --> _matter_matter_http_client
  _matter_issue_controller --> _matter_team
  _matter_issue_controller --> _matter_vocab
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
  _matter_matter_server --> _matter_agent_channel
  _matter_matter_server --> _matter_agent_channel_controller
  _matter_matter_server --> _matter_auth_host
  _matter_matter_server --> _matter_authorize
  _matter_matter_server --> _matter_comment_controller
  _matter_matter_server --> _matter_document_controller
  _matter_matter_server --> _matter_identity
  _matter_matter_server --> _matter_identity_controller
  _matter_matter_server --> _matter_issue_controller
  _matter_matter_server --> _matter_mcp
  _matter_matter_server --> _matter_project_controller
  _matter_matter_server --> _matter_realtime_controller
  _matter_matter_server --> _matter_references_controller
  _matter_matter_server --> _matter_repo_docs
  _matter_matter_server --> _matter_storage
  _matter_matter_server --> _matter_storage_sqlite
  _matter_matter_server --> _matter_team
  _matter_matter_server --> _matter_team_controller
  _matter_matter_server --> _matter_vocab
  _matter_project_controller --> _matter_blocks
  _matter_project_controller --> _matter_identity
  _matter_project_controller --> _matter_project
  _matter_project_controller --> _matter_saved_view
  _matter_project_controller --> _matter_storage
  _matter_project_controller --> _matter_matter_http_client
  _matter_project_controller --> _matter_team
  _matter_project_controller --> _matter_vocab
  _matter_realtime_controller --> _matter_authorize
  _matter_realtime_controller --> _matter_events
  _matter_realtime_controller --> _matter_identity
  _matter_realtime_controller --> _matter_storage
  _matter_realtime_controller --> _matter_vocab
  _matter_realtime_controller --> _matter_matter_http_client
  _matter_realtime_controller --> _matter_team
  _matter_references_controller --> _matter_authorize
  _matter_references_controller --> _matter_blocks
  _matter_references_controller --> _matter_identity
  _matter_references_controller --> _matter_storage
  _matter_references_controller --> _matter_vocab
  _matter_references_controller --> _matter_matter_http_client
  _matter_references_controller --> _matter_team
  _matter_team_controller --> _matter_authorize
  _matter_team_controller --> _matter_identity
  _matter_team_controller --> _matter_matter_http_client
  _matter_team_controller --> _matter_storage
  _matter_team_controller --> _matter_team
  _matter_team_controller --> _matter_vocab
  _matter_ui_llm --> _matter_llm_controller
  _matter_ui_llm --> _matter_llm_ledger
  _matter_ui_matter --> _matter_blocks
  _matter_ui_matter --> _matter_client_data
  _matter_ui_matter --> _matter_comment_controller
  _matter_ui_matter --> _matter_document_controller
  _matter_ui_matter --> _matter_identity_controller
  _matter_ui_matter --> _matter_issue_controller
  _matter_ui_matter --> _matter_project_controller
  _matter_ui_matter --> _matter_realtime_controller
  _matter_ui_matter --> _matter_references_controller
  _matter_ui_matter --> _matter_saved_view
  _matter_ui_matter --> _matter_team_controller
  _matter_ui_matter --> _matter_vocab
  _matter_ui_workspace_hub --> _matter_ui_right_rail
  _matter_auth_host --> _matter_authorize
  _matter_auth_host --> _matter_identity
  _matter_auth_host --> _matter_storage
  _matter_auth_host --> _matter_vocab
  _matter_authorize --> _matter_vocab
  _matter_identity --> _matter_authorize
  _matter_identity --> _matter_storage
  _matter_identity --> _matter_vocab
  _matter_team --> _matter_storage
  _matter_team --> _matter_vocab
  _matter_sync_github --> _matter_issue
  _matter_sync_github --> _matter_storage
  _matter_sync_github --> _matter_vocab
  _matter_comment --> _matter_blocks
  _matter_comment --> _matter_storage
  _matter_events --> _matter_storage
  _matter_document --> _matter_blocks
  _matter_document --> _matter_references
  _matter_document --> _matter_storage
  _matter_document --> _matter_vocab
  _matter_document --> _matter_team
  _matter_references --> _matter_blocks
  _matter_references --> _matter_storage
  _matter_repo_docs --> _matter_document
  _matter_repo_docs --> _matter_references
  _matter_repo_docs --> _matter_storage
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
  _matter_llm_gateway --> _matter_llm_accounting
  _matter_llm_gateway --> _matter_llm_agent
  _matter_llm_gateway --> _matter_llm_agent_qoder
  _matter_llm_gateway --> _matter_llm_agent_trae
  _matter_llm_gateway --> _matter_llm_agent_workbuddy
  _matter_llm_gateway --> _matter_llm_balance
  _matter_llm_gateway --> _matter_llm_catalog
  _matter_llm_gateway --> _matter_llm_catalog_kit
  _matter_llm_gateway --> _matter_llm_pricing
  _matter_llm_ledger --> _matter_llm_catalog_kit
  _matter_llm_price_modelsdev --> _matter_llm_pricing
  _matter_llm_price_upstream --> _matter_llm_pricing
  _matter_issue --> _matter_blocks
  _matter_issue --> _matter_events
  _matter_issue --> _matter_references
  _matter_issue --> _matter_storage
  _matter_issue --> _matter_vocab
  _matter_issue --> _matter_team
  _matter_project --> _matter_blocks
  _matter_project --> _matter_document
  _matter_project --> _matter_storage
  _matter_project --> _matter_vocab
  _matter_project --> _matter_team
  _matter_saved_view --> _matter_storage
  _matter_saved_view --> _matter_vocab
  _matter_storage_sqlite --> _matter_storage
```
