# DSH 官方包依赖图

> 数据源：`pnpm-lock.yaml` importers + `docs/module-graph.md` + `docs/config-catalog.md`。
> 组级图（`packages/<group>`），边上的数字是包级边数。

## Peer dependency graph（共享服务契约）

来源：`dsh-peer-groups.mmd`

```mermaid
flowchart LR
  g_account["account"]
  g_acp["acp"]
  g_api["api"]
  g_attachment["attachment"]
  g_boot["boot"]
  g_browser_use["browser-use"]
  g_bundle["bundle"]
  g_client["client"]
  g_compaction["compaction"]
  g_computer_use["computer-use"]
  g_connector["connector"]
  g_context["context"]
  g_core["core"]
  g_credentials["credentials"]
  g_deliverables["deliverables"]
  g_document["document"]
  g_experimental["experimental"]
  g_extensions["extensions"]
  g_feedback["feedback"]
  g_fs["fs"]
  g_goal["goal"]
  g_guard["guard"]
  g_host["host"]
  g_identity["identity"]
  g_interaction["interaction"]
  g_jobs["jobs"]
  g_llm["llm"]
  g_lsp["lsp"]
  g_mcp["mcp"]
  g_plan["plan"]
  g_preset["preset"]
  g_ptc_runtime["ptc-runtime"]
  g_sandbox["sandbox"]
  g_schedule["schedule"]
  g_sdk["sdk"]
  g_session["session"]
  g_session_query["session-query"]
  g_settings["settings"]
  g_shell["shell"]
  g_skill["skill"]
  g_spill["spill"]
  g_ssh["ssh"]
  g_storage["storage"]
  g_subagent["subagent"]
  g_subprocess["subprocess"]
  g_team["team"]
  g_telemetry["telemetry"]
  g_terminal["terminal"]
  g_test_support["test-support"]
  g_todo["todo"]
  g_typert["typert"]
  g_util["util"]
  g_web["web"]
  g_workflow["workflow"]
  g_workspace["workspace"]
  g_experimental -->|90| g_core
  g_session -->|32| g_core
  g_experimental -->|23| g_session
  g_subagent -->|21| g_core
  g_experimental -->|20| g_llm
  g_experimental -->|18| g_util
  g_context -->|16| g_core
  g_interaction -->|16| g_core
  g_test_support -->|13| g_client
  g_test_support -->|13| g_core
  g_shell -->|11| g_core
  g_experimental -->|10| g_subprocess
  g_llm -->|10| g_util
  g_session -->|10| g_llm
  g_goal -->|9| g_core
  g_session_query -->|9| g_session
  g_shell -->|9| g_sandbox
  g_workflow -->|9| g_core
  g_api -->|8| g_core
  g_context -->|8| g_session
  g_experimental -->|8| g_credentials
  g_experimental -->|8| g_interaction
  g_extensions -->|8| g_core
  g_fs -->|8| g_core
  g_mcp -->|8| g_core
  g_shell -->|8| g_util
  g_core -->|7| g_llm
  g_deliverables -->|7| g_core
  g_fs -->|7| g_sandbox
  g_jobs -->|7| g_core
  g_llm -->|7| g_core
  g_session_query -->|7| g_core
  g_subagent -->|7| g_llm
  g_web -->|7| g_core
  g_api -->|6| g_util
  g_compaction -->|6| g_core
  g_compaction -->|6| g_llm
  g_experimental -->|6| g_fs
  g_experimental -->|6| g_sandbox
  g_preset -->|6| g_core
  g_sdk -->|6| g_interaction
  g_session -->|6| g_util
  g_ssh -->|6| g_sandbox
  g_team -->|6| g_core
  g_api -->|5| g_session
  g_core -->|5| g_session
  g_credentials -->|5| g_util
  g_experimental -->|5| g_settings
  g_experimental -->|5| g_storage
  g_sandbox -->|5| g_core
  g_schedule -->|5| g_core
  g_sdk -->|5| g_core
  g_shell -->|5| g_subprocess
  g_subagent -->|5| g_util
  g_test_support -->|5| g_llm
  g_account -->|4| g_util
  g_api -->|4| g_typert
  g_boot -->|4| g_util
  g_experimental -->|4| g_browser_use
  g_experimental -->|4| g_computer_use
  g_experimental -->|4| g_subagent
  g_extensions -->|4| g_boot
  g_fs -->|4| g_util
  g_goal -->|4| g_llm
  g_interaction -->|4| g_llm
  g_interaction -->|4| g_typert
  g_mcp -->|4| g_util
  g_plan -->|4| g_core
  g_sdk -->|4| g_llm
  g_shell -->|4| g_session
  g_skill -->|4| g_core
  g_skill -->|4| g_util
  g_ssh -->|4| g_fs
  g_ssh -->|4| g_subprocess
  g_subagent -->|4| g_subprocess
  g_subprocess -->|4| g_util
  g_web -->|4| g_util
  g_account -->|3| g_credentials
  g_api -->|3| g_client
  g_bundle -->|3| g_core
  g_compaction -->|3| g_interaction
  g_connector -->|3| g_skill
  g_context -->|3| g_llm
  g_context -->|3| g_util
  g_core -->|3| g_util
  g_experimental -->|3| g_attachment
  g_experimental -->|3| g_session_query
  g_experimental -->|3| g_shell
  g_experimental -->|3| g_typert
  g_extensions -->|3| g_llm
  g_fs -->|3| g_llm
  g_guard -->|3| g_core
  g_host -->|3| g_client
  g_interaction -->|3| g_session
  g_jobs -->|3| g_util
  g_llm -->|3| g_account
  g_llm -->|3| g_credentials
  g_lsp -->|3| g_llm
  g_lsp -->|3| g_util
  g_mcp -->|3| g_credentials
  g_ptc_runtime -->|3| g_sandbox
  g_spill -->|3| g_core
  g_spill -->|3| g_llm
  g_subagent -->|3| g_session
  g_terminal -->|3| g_core
  g_test_support -->|3| g_api
  g_test_support -->|3| g_session
  g_todo -->|3| g_core
  g_workflow -->|3| g_llm
  g_acp -->|2| g_core
  g_acp -->|2| g_llm
  g_api -->|2| g_llm
  g_api -->|2| g_preset
  g_api -->|2| g_workspace
  g_attachment -->|2| g_util
  g_boot -->|2| g_core
  g_boot -->|2| g_sandbox
  g_boot -->|2| g_subprocess
  g_boot -->|2| g_typert
  g_bundle -->|2| g_interaction
  g_connector -->|2| g_subprocess
  g_context -->|2| g_typert
  g_core -->|2| g_interaction
  g_core -->|2| g_sandbox
  g_deliverables -->|2| g_fs
  g_deliverables -->|2| g_session
  g_document -->|2| g_core
  g_experimental -->|2| g_account
  g_experimental -->|2| g_client
  g_experimental -->|2| g_host
  g_experimental -->|2| g_mcp
  g_experimental -->|2| g_preset
  g_experimental -->|2| g_terminal
  g_experimental -->|2| g_workspace
  g_extensions -->|2| g_skill
  g_extensions -->|2| g_typert
  g_feedback -->|2| g_core
  g_feedback -->|2| g_typert
  g_fs -->|2| g_session
  g_goal -->|2| g_session
  g_identity -->|2| g_util
  g_interaction -->|2| g_sandbox
  g_llm -->|2| g_attachment
  g_llm -->|2| g_compaction
  g_llm -->|2| g_fs
  g_llm -->|2| g_session
  g_lsp -->|2| g_core
  g_mcp -->|2| g_llm
  g_plan -->|2| g_interaction
  g_ptc_runtime -->|2| g_util
  g_sandbox -->|2| g_llm
  g_schedule -->|2| g_llm
  g_schedule -->|2| g_session
  g_schedule -->|2| g_subagent
  g_schedule -->|2| g_util
  g_sdk -->|2| g_subagent
  g_sdk -->|2| g_util
  g_session -->|2| g_feedback
  g_shell -->|2| g_interaction
  g_shell -->|2| g_jobs
  g_shell -->|2| g_llm
  g_shell -->|2| g_terminal
  g_skill -->|2| g_llm
  g_ssh -->|2| g_util
  g_subagent -->|2| g_interaction
  g_subagent -->|2| g_preset
  g_subagent -->|2| g_sandbox
  g_team -->|2| g_session
  g_team -->|2| g_subagent
  g_terminal -->|2| g_sandbox
  g_test_support -->|2| g_typert
  g_test_support -->|2| g_util
  g_web -->|2| g_account
  g_web -->|2| g_credentials
  g_web -->|2| g_llm
  g_workflow -->|2| g_sandbox
  g_workspace -->|2| g_storage
  g_account -->|1| g_host
  g_account -->|1| g_typert
  g_acp -->|1| g_attachment
  g_acp -->|1| g_interaction
  g_acp -->|1| g_mcp
  g_acp -->|1| g_session
  g_api -->|1| g_attachment
  g_api -->|1| g_credentials
  g_api -->|1| g_fs
  g_api -->|1| g_host
  g_api -->|1| g_interaction
  g_api -->|1| g_session_query
  g_api -->|1| g_settings
  g_api -->|1| g_skill
  g_api -->|1| g_storage
  g_api -->|1| g_subagent
  g_api -->|1| g_subprocess
  g_boot -->|1| g_host
  g_boot -->|1| g_interaction
  g_boot -->|1| g_llm
  g_boot -->|1| g_settings
  g_boot -->|1| g_storage
  g_bundle -->|1| g_fs
  g_bundle -->|1| g_llm
  g_bundle -->|1| g_sandbox
  g_bundle -->|1| g_session_query
  g_bundle -->|1| g_shell
  g_bundle -->|1| g_subagent
  g_client -->|1| g_core
  g_client -->|1| g_credentials
  g_client -->|1| g_host
  g_client -->|1| g_util
  g_compaction -->|1| g_session
  g_connector -->|1| g_core
  g_context -->|1| g_compaction
  g_context -->|1| g_fs
  g_context -->|1| g_session_query
  g_context -->|1| g_shell
  g_context -->|1| g_spill
  g_context -->|1| g_subagent
  g_core -->|1| g_ptc_runtime
  g_core -->|1| g_typert
  g_core -->|1| g_workspace
  g_deliverables -->|1| g_llm
  g_deliverables -->|1| g_subprocess
  g_document -->|1| g_attachment
  g_document -->|1| g_fs
  g_document -->|1| g_llm
  g_document -->|1| g_session
  g_document -->|1| g_skill
  g_document -->|1| g_subagent
  g_document -->|1| g_util
  g_experimental -->|1| g_api
  g_experimental -->|1| g_boot
  g_experimental -->|1| g_context
  g_experimental -->|1| g_jobs
  g_experimental -->|1| g_ptc_runtime
  g_experimental -->|1| g_skill
  g_experimental -->|1| g_web
  g_experimental -->|1| g_workflow
  g_extensions -->|1| g_util
  g_feedback -->|1| g_identity
  g_feedback -->|1| g_interaction
  g_feedback -->|1| g_llm
  g_feedback -->|1| g_session
  g_fs -->|1| g_attachment
  g_fs -->|1| g_interaction
  g_fs -->|1| g_spill
  g_fs -->|1| g_subprocess
  g_goal -->|1| g_interaction
  g_goal -->|1| g_subagent
  g_goal -->|1| g_typert
  g_guard -->|1| g_llm
  g_guard -->|1| g_util
  g_host -->|1| g_preset
  g_host -->|1| g_telemetry
  g_host -->|1| g_typert
  g_host -->|1| g_util
  g_interaction -->|1| g_attachment
  g_interaction -->|1| g_shell
  g_jobs -->|1| g_llm
  g_jobs -->|1| g_workspace
  g_llm -->|1| g_identity
  g_llm -->|1| g_preset
  g_lsp -->|1| g_fs
  g_lsp -->|1| g_session
  g_lsp -->|1| g_subprocess
  g_mcp -->|1| g_attachment
  g_mcp -->|1| g_host
  g_mcp -->|1| g_subprocess
  g_mcp -->|1| g_typert
  g_plan -->|1| g_llm
  g_plan -->|1| g_session
  g_plan -->|1| g_util
  g_preset -->|1| g_session
  g_preset -->|1| g_settings
  g_preset -->|1| g_typert
  g_ptc_runtime -->|1| g_attachment
  g_ptc_runtime -->|1| g_core
  g_ptc_runtime -->|1| g_fs
  g_ptc_runtime -->|1| g_subprocess
  g_sandbox -->|1| g_session
  g_sandbox -->|1| g_skill
  g_sandbox -->|1| g_subprocess
  g_sandbox -->|1| g_util
  g_schedule -->|1| g_api
  g_schedule -->|1| g_storage
  g_schedule -->|1| g_typert
  g_schedule -->|1| g_workspace
  g_sdk -->|1| g_account
  g_sdk -->|1| g_attachment
  g_sdk -->|1| g_goal
  g_sdk -->|1| g_mcp
  g_sdk -->|1| g_schedule
  g_sdk -->|1| g_session
  g_session_query -->|1| g_llm
  g_session_query -->|1| g_todo
  g_session_query -->|1| g_workspace
  g_session -->|1| g_api
  g_session -->|1| g_fs
  g_session -->|1| g_identity
  g_session -->|1| g_storage
  g_session -->|1| g_subagent
  g_session -->|1| g_telemetry
  g_session -->|1| g_workspace
  g_settings -->|1| g_core
  g_settings -->|1| g_util
  g_shell -->|1| g_boot
  g_skill -->|1| g_fs
  g_skill -->|1| g_session
  g_spill -->|1| g_attachment
  g_spill -->|1| g_fs
  g_spill -->|1| g_util
  g_ssh -->|1| g_session
  g_subagent -->|1| g_attachment
  g_subagent -->|1| g_sdk
  g_subagent -->|1| g_session_query
  g_subagent -->|1| g_team
  g_subagent -->|1| g_typert
  g_subagent -->|1| g_workspace
  g_team -->|1| g_llm
  g_team -->|1| g_typert
  g_telemetry -->|1| g_core
  g_terminal -->|1| g_session
  g_terminal -->|1| g_subprocess
  g_terminal -->|1| g_util
  g_test_support -->|1| g_attachment
  g_test_support -->|1| g_compaction
  g_test_support -->|1| g_fs
  g_test_support -->|1| g_subagent
  g_todo -->|1| g_llm
  g_todo -->|1| g_session
  g_typert -->|1| g_util
  g_util -->|1| g_fs
  g_util -->|1| g_sandbox
  g_util -->|1| g_subprocess
  g_workflow -->|1| g_jobs
  g_workflow -->|1| g_ptc_runtime
  g_workflow -->|1| g_session
  g_workflow -->|1| g_subagent
  g_workspace -->|1| g_core
  g_workspace -->|1| g_session
  g_workspace -->|1| g_typert
```

## Runtime dependency graph（实现组合）

来源：`dsh-runtime-groups.mmd`

```mermaid
flowchart LR
  g_account["account"]
  g_acp["acp"]
  g_api["api"]
  g_attachment["attachment"]
  g_boot["boot"]
  g_bundle["bundle"]
  g_client["client"]
  g_compaction["compaction"]
  g_computer_use["computer-use"]
  g_connector["connector"]
  g_context["context"]
  g_core["core"]
  g_credentials["credentials"]
  g_deliverables["deliverables"]
  g_document["document"]
  g_experimental["experimental"]
  g_extensions["extensions"]
  g_feedback["feedback"]
  g_fs["fs"]
  g_goal["goal"]
  g_guard["guard"]
  g_host["host"]
  g_identity["identity"]
  g_interaction["interaction"]
  g_jobs["jobs"]
  g_llm["llm"]
  g_lsp["lsp"]
  g_mcp["mcp"]
  g_plan["plan"]
  g_preset["preset"]
  g_ptc_runtime["ptc-runtime"]
  g_sandbox["sandbox"]
  g_schedule["schedule"]
  g_sdk["sdk"]
  g_session["session"]
  g_session_query["session-query"]
  g_settings["settings"]
  g_shared_texture["shared-texture"]
  g_shell["shell"]
  g_skill["skill"]
  g_spill["spill"]
  g_ssh["ssh"]
  g_storage["storage"]
  g_subagent["subagent"]
  g_subprocess["subprocess"]
  g_team["team"]
  g_telemetry["telemetry"]
  g_terminal["terminal"]
  g_test_support["test-support"]
  g_todo["todo"]
  g_typert["typert"]
  g_util["util"]
  g_web["web"]
  g_workflow["workflow"]
  g_workspace["workspace"]
  g_bundle -->|79| g_client
  g_experimental -->|70| g_util
  g_bundle -->|21| g_session
  g_boot -->|18| g_util
  g_api -->|17| g_util
  g_bundle -->|16| g_core
  g_session -->|16| g_util
  g_bundle -->|14| g_llm
  g_core -->|12| g_util
  g_experimental -->|12| g_typert
  g_bundle -->|11| g_shell
  g_connector -->|11| g_util
  g_llm -->|11| g_util
  g_bundle -->|10| g_boot
  g_bundle -->|10| g_context
  g_bundle -->|10| g_extensions
  g_bundle -->|9| g_api
  g_bundle -->|9| g_compaction
  g_bundle -->|9| g_fs
  g_bundle -->|9| g_host
  g_bundle -->|9| g_skill
  g_client -->|9| g_typert
  g_subagent -->|9| g_util
  g_bundle -->|8| g_interaction
  g_client -->|8| g_util
  g_experimental -->|8| g_core
  g_bundle -->|7| g_subagent
  g_experimental -->|7| g_session
  g_bundle -->|6| g_deliverables
  g_bundle -->|6| g_goal
  g_bundle -->|6| g_preset
  g_bundle -->|6| g_web
  g_experimental -->|6| g_storage
  g_extensions -->|6| g_util
  g_fs -->|6| g_util
  g_interaction -->|6| g_util
  g_mcp -->|6| g_util
  g_ssh -->|6| g_util
  g_api -->|5| g_typert
  g_bundle -->|5| g_mcp
  g_compaction -->|5| g_util
  g_context -->|5| g_util
  g_bundle -->|4| g_document
  g_bundle -->|4| g_jobs
  g_bundle -->|4| g_sandbox
  g_bundle -->|4| g_schedule
  g_bundle -->|4| g_terminal
  g_bundle -->|4| g_workflow
  g_experimental -->|4| g_boot
  g_experimental -->|4| g_llm
  g_extensions -->|4| g_client
  g_host -->|4| g_util
  g_sandbox -->|4| g_util
  g_session -->|4| g_llm
  g_ssh -->|4| g_core
  g_ssh -->|4| g_sandbox
  g_bundle -->|3| g_account
  g_bundle -->|3| g_storage
  g_bundle -->|3| g_subprocess
  g_bundle -->|3| g_util
  g_document -->|3| g_util
  g_experimental -->|3| g_mcp
  g_experimental -->|3| g_sandbox
  g_goal -->|3| g_util
  g_lsp -->|3| g_util
  g_sdk -->|3| g_util
  g_ssh -->|3| g_fs
  g_ssh -->|3| g_subprocess
  g_test_support -->|3| g_session
  g_web -->|3| g_util
  g_attachment -->|2| g_util
  g_bundle -->|2| g_attachment
  g_bundle -->|2| g_connector
  g_bundle -->|2| g_credentials
  g_bundle -->|2| g_feedback
  g_bundle -->|2| g_guard
  g_bundle -->|2| g_plan
  g_bundle -->|2| g_sdk
  g_bundle -->|2| g_session_query
  g_bundle -->|2| g_spill
  g_bundle -->|2| g_team
  g_bundle -->|2| g_todo
  g_bundle -->|2| g_typert
  g_bundle -->|2| g_workspace
  g_experimental -->|2| g_client
  g_experimental -->|2| g_computer_use
  g_experimental -->|2| g_fs
  g_experimental -->|2| g_interaction
  g_experimental -->|2| g_preset
  g_experimental -->|2| g_subprocess
  g_extensions -->|2| g_interaction
  g_jobs -->|2| g_util
  g_schedule -->|2| g_util
  g_session_query -->|2| g_session
  g_session_query -->|2| g_util
  g_ssh -->|2| g_ptc_runtime
  g_subprocess -->|2| g_util
  g_team -->|2| g_util
  g_terminal -->|2| g_util
  g_test_support -->|2| g_core
  g_test_support -->|2| g_util
  g_typert -->|2| g_util
  g_workflow -->|2| g_util
  g_acp -->|1| g_util
  g_boot -->|1| g_identity
  g_bundle -->|1| g_acp
  g_bundle -->|1| g_ptc_runtime
  g_bundle -->|1| g_settings
  g_bundle -->|1| g_shared_texture
  g_bundle -->|1| g_telemetry
  g_connector -->|1| g_skill
  g_context -->|1| g_fs
  g_core -->|1| g_boot
  g_core -->|1| g_llm
  g_credentials -->|1| g_util
  g_document -->|1| g_subprocess
  g_document -->|1| g_typert
  g_experimental -->|1| g_attachment
  g_experimental -->|1| g_session_query
  g_experimental -->|1| g_terminal
  g_experimental -->|1| g_workflow
  g_feedback -->|1| g_util
  g_host -->|1| g_credentials
  g_host -->|1| g_subprocess
  g_llm -->|1| g_typert
  g_plan -->|1| g_util
  g_preset -->|1| g_boot
  g_ptc_runtime -->|1| g_util
  g_sandbox -->|1| g_subprocess
  g_session -->|1| g_compaction
  g_settings -->|1| g_boot
  g_settings -->|1| g_util
  g_skill -->|1| g_fs
  g_skill -->|1| g_util
  g_spill -->|1| g_util
  g_ssh -->|1| g_llm
  g_ssh -->|1| g_session
  g_ssh -->|1| g_skill
  g_ssh -->|1| g_typert
  g_subagent -->|1| g_sdk
  g_terminal -->|1| g_shell
  g_util -->|1| g_fs
  g_web -->|1| g_typert
  g_workspace -->|1| g_util
```

## Dev dependency graph（测试/类型）

来源：`dsh-dev-groups.mmd`

```mermaid
flowchart LR
  g_account["account"]
  g_acp["acp"]
  g_api["api"]
  g_attachment["attachment"]
  g_boot["boot"]
  g_browser_use["browser-use"]
  g_bundle["bundle"]
  g_client["client"]
  g_compaction["compaction"]
  g_computer_use["computer-use"]
  g_connector["connector"]
  g_context["context"]
  g_core["core"]
  g_credentials["credentials"]
  g_deliverables["deliverables"]
  g_document["document"]
  g_experimental["experimental"]
  g_extensions["extensions"]
  g_feedback["feedback"]
  g_fs["fs"]
  g_goal["goal"]
  g_guard["guard"]
  g_host["host"]
  g_identity["identity"]
  g_interaction["interaction"]
  g_jobs["jobs"]
  g_llm["llm"]
  g_lsp["lsp"]
  g_mcp["mcp"]
  g_plan["plan"]
  g_preset["preset"]
  g_ptc_runtime["ptc-runtime"]
  g_sandbox["sandbox"]
  g_schedule["schedule"]
  g_sdk["sdk"]
  g_session["session"]
  g_session_query["session-query"]
  g_settings["settings"]
  g_shared_texture["shared-texture"]
  g_shell["shell"]
  g_skill["skill"]
  g_spill["spill"]
  g_ssh["ssh"]
  g_storage["storage"]
  g_subagent["subagent"]
  g_subprocess["subprocess"]
  g_team["team"]
  g_telemetry["telemetry"]
  g_terminal["terminal"]
  g_test_support["test-support"]
  g_todo["todo"]
  g_typert["typert"]
  g_util["util"]
  g_web["web"]
  g_workflow["workflow"]
  g_workspace["workspace"]
  g_experimental -->|217| g_core
  g_experimental -->|203| g_client
  g_experimental -->|120| g_session
  g_client -->|109| g_api
  g_client -->|98| g_util
  g_client -->|74| g_test_support
  g_experimental -->|72| g_test_support
  g_client -->|65| g_core
  g_session -->|55| g_core
  g_experimental -->|49| g_llm
  g_experimental -->|48| g_util
  g_experimental -->|47| g_sandbox
  g_experimental -->|44| g_api
  g_experimental -->|39| g_fs
  g_experimental -->|37| g_subprocess
  g_subagent -->|35| g_core
  g_subagent -->|33| g_session
  g_context -->|32| g_core
  g_experimental -->|28| g_storage
  g_shell -->|28| g_core
  g_interaction -->|26| g_core
  g_session -->|25| g_test_support
  g_api -->|23| g_client
  g_fs -->|23| g_core
  g_llm -->|22| g_core
  g_api -->|21| g_core
  g_goal -->|21| g_core
  g_session -->|21| g_util
  g_experimental -->|20| g_attachment
  g_experimental -->|20| g_boot
  g_test_support -->|20| g_client
  g_context -->|18| g_session
  g_test_support -->|18| g_core
  g_experimental -->|17| g_shell
  g_session_query -->|17| g_session
  g_shell -->|17| g_session
  g_client -->|16| g_llm
  g_compaction -->|16| g_core
  g_extensions -->|16| g_core
  g_llm -->|16| g_util
  g_client -->|15| g_typert
  g_core -->|15| g_session
  g_deliverables -->|15| g_core
  g_mcp -->|15| g_core
  g_session -->|15| g_llm
  g_shell -->|15| g_sandbox
  g_api -->|14| g_util
  g_connector -->|14| g_core
  g_experimental -->|14| g_credentials
  g_schedule -->|14| g_core
  g_session_query -->|14| g_core
  g_shell -->|14| g_util
  g_skill -->|14| g_core
  g_workflow -->|14| g_core
  g_api -->|13| g_session
  g_client -->|13| g_host
  g_shell -->|13| g_subprocess
  g_subagent -->|13| g_llm
  g_subagent -->|13| g_test_support
  g_client -->|12| g_interaction
  g_experimental -->|12| g_interaction
  g_jobs -->|12| g_core
  g_web -->|12| g_core
  g_web -->|12| g_util
  g_api -->|11| g_test_support
  g_bundle -->|11| g_core
  g_client -->|11| g_session
  g_context -->|11| g_test_support
  g_experimental -->|11| g_ptc_runtime
  g_extensions -->|11| g_client
  g_preset -->|11| g_core
  g_session_query -->|11| g_client
  g_boot -->|10| g_core
  g_compaction -->|10| g_llm
  g_connector -->|10| g_session
  g_core -->|10| g_test_support
  g_experimental -->|10| g_settings
  g_experimental -->|10| g_typert
  g_fs -->|10| g_session
  g_fs -->|10| g_util
  g_llm -->|10| g_session
  g_team -->|10| g_core
  g_connector -->|9| g_mcp
  g_core -->|9| g_llm
  g_document -->|9| g_core
  g_goal -->|9| g_session
  g_host -->|9| g_client
  g_sdk -->|9| g_core
  g_shell -->|9| g_test_support
  g_subagent -->|9| g_util
  g_api -->|8| g_typert
  g_boot -->|8| g_util
  g_client -->|8| g_settings
  g_connector -->|8| g_client
  g_context -->|8| g_util
  g_deliverables -->|8| g_session
  g_experimental -->|8| g_subagent
  g_fs -->|8| g_llm
  g_fs -->|8| g_sandbox
  g_interaction -->|8| g_session
  g_llm -->|8| g_test_support
  g_plan -->|8| g_core
  g_skill -->|8| g_util
  g_spill -->|8| g_core
  g_subagent -->|8| g_subprocess
  g_api -->|7| g_interaction
  g_client -->|7| g_attachment
  g_context -->|7| g_llm
  g_core -->|7| g_util
  g_deliverables -->|7| g_fs
  g_experimental -->|7| g_account
  g_experimental -->|7| g_session_query
  g_extensions -->|7| g_util
  g_fs -->|7| g_test_support
  g_interaction -->|7| g_test_support
  g_llm -->|7| g_account
  g_mcp -->|7| g_util
  g_team -->|7| g_subagent
  g_test_support -->|7| g_util
  g_todo -->|7| g_core
  g_web -->|7| g_llm
  g_compaction -->|6| g_test_support
  g_context -->|6| g_fs
  g_experimental -->|6| g_jobs
  g_experimental -->|6| g_preset
  g_extensions -->|6| g_api
  g_extensions -->|6| g_session
  g_goal -->|6| g_test_support
  g_guard -->|6| g_core
  g_llm -->|6| g_credentials
  g_mcp -->|6| g_session
  g_sandbox -->|6| g_core
  g_sdk -->|6| g_interaction
  g_session -->|6| g_client
  g_shell -->|6| g_jobs
  g_ssh -->|6| g_sandbox
  g_team -->|6| g_session
  g_terminal -->|6| g_core
  g_test_support -->|6| g_api
  g_test_support -->|6| g_llm
  g_workflow -->|6| g_session
  g_acp -->|5| g_core
  g_api -->|5| g_fs
  g_client -->|5| g_boot
  g_compaction -->|5| g_session
  g_connector -->|5| g_skill
  g_connector -->|5| g_subprocess
  g_credentials -->|5| g_util
  g_experimental -->|5| g_computer_use
  g_experimental -->|5| g_host
  g_experimental -->|5| g_workspace
  g_extensions -->|5| g_boot
  g_feedback -->|5| g_core
  g_host -->|5| g_typert
  g_interaction -->|5| g_llm
  g_lsp -->|5| g_core
  g_lsp -->|5| g_util
  g_preset -->|5| g_session
  g_schedule -->|5| g_session
  g_schedule -->|5| g_test_support
  g_sdk -->|5| g_llm
  g_session_query -->|5| g_test_support
  g_shell -->|5| g_llm
  g_spill -->|5| g_llm
  g_subprocess -->|5| g_util
  g_test_support -->|5| g_session
  g_web -->|5| g_account
  g_web -->|5| g_credentials
  g_web -->|5| g_session
```
