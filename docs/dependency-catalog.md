# Dependency catalog

> Generated from package manifests; do not edit.

| Package | Runtime dependencies |
|---|---|
| `@matter/agent-channel` | `@matter/authorize` (`workspace:*`)<br>`@matter/issue` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/agent-channel-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/agent-channel` (`workspace:*`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/agent-channel-worker` | `@matter/agent-channel` (`workspace:*`)<br>`@matter/storage` (`workspace:*`) |
| `@matter/auth-host` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/authorize` | `@matter/vocab` (`workspace:*`) |
| `@matter/blocks` | `mdast-util-from-markdown` (`^2.0.2`)<br>`mdast-util-gfm` (`^3.1.0`)<br>`micromark-extension-gfm` (`^3.0.0`)<br>`zod` (`4.6.6`) |
| `@matter/client-data` | `react` (`^19.3.1`) |
| `@matter/comment` | `@matter/blocks` (`workspace:*`)<br>`@matter/storage` (`workspace:*`) |
| `@matter/comment-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/blocks` (`workspace:*`)<br>`@matter/comment` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/document` | `@matter/blocks` (`workspace:*`)<br>`@matter/references` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/document-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/blocks` (`workspace:*`)<br>`@matter/document` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/events` | `@matter/storage` (`workspace:*`) |
| `@matter/identity` | `@matter/authorize` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/identity-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/agent-channel` (`workspace:*`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/issue` | `@matter/blocks` (`workspace:*`)<br>`@matter/events` (`workspace:*`)<br>`@matter/references` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/issue-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/blocks` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/issue` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/llm-accounting` | `@matter/llm-balance` (`workspace:*`)<br>`@matter/llm-catalog-kit` (`workspace:*`)<br>`@matter/llm-ledger` (`workspace:*`)<br>`@matter/llm-pricing` (`workspace:*`) |
| `@matter/llm-accounting-controller` | `@matter/llm-accounting` (`workspace:*`)<br>`@matter/llm-balance` (`workspace:*`)<br>`@matter/llm-catalog` (`workspace:*`)<br>`@matter/llm-catalog-kit` (`workspace:*`)<br>`@matter/llm-ledger` (`workspace:*`)<br>`@matter/llm-pricing` (`workspace:*`)<br>`@matter/llm-serving` (`workspace:*`) |
| `@matter/llm-agent` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-attachment` (`0.4.0-rc.1`)<br>`@deepseek-ai/dsh-error` (`>=0.4.0-alpha.1 <0.5.0`)<br>`@deepseek-ai/dsh-llm` (`0.4.0-rc.1`) |
| `@matter/llm-agent-host` | `@matter/llm-agent` (`workspace:*`)<br>`@matter/llm-agent-qoder` (`workspace:*`)<br>`@matter/llm-agent-trae` (`workspace:*`)<br>`@matter/llm-agent-workbuddy` (`workspace:*`) |
| `@matter/llm-agent-qoder` | `@matter/llm-agent` (`workspace:*`) |
| `@matter/llm-agent-trae` | `@matter/llm-agent` (`workspace:*`) |
| `@matter/llm-agent-workbuddy` | `@matter/llm-agent` (`workspace:*`) |
| `@matter/llm-balance` | - |
| `@matter/llm-catalog` | `@matter/llm-catalog-kit` (`workspace:*`) |
| `@matter/llm-catalog-kit` | - |
| `@matter/llm-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/llm-accounting` (`workspace:*`)<br>`@matter/llm-accounting-controller` (`workspace:*`)<br>`@matter/llm-balance` (`workspace:*`)<br>`@matter/llm-catalog` (`workspace:*`)<br>`@matter/llm-catalog-kit` (`workspace:*`)<br>`@matter/llm-ledger` (`workspace:*`)<br>`@matter/llm-pricing` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/llm-e2e` | - |
| `@matter/llm-gateway` | `@matter/llm-accounting` (`workspace:*`)<br>`@matter/llm-agent` (`workspace:*`)<br>`@matter/llm-agent-qoder` (`workspace:*`)<br>`@matter/llm-agent-trae` (`workspace:*`)<br>`@matter/llm-agent-workbuddy` (`workspace:*`)<br>`@matter/llm-balance` (`workspace:*`)<br>`@matter/llm-catalog` (`workspace:*`)<br>`@matter/llm-catalog-kit` (`workspace:*`)<br>`@matter/llm-pricing` (`workspace:*`) |
| `@matter/llm-ledger` | `@matter/llm-catalog-kit` (`workspace:*`) |
| `@matter/llm-price-modelsdev` | `@matter/llm-pricing` (`workspace:*`) |
| `@matter/llm-price-upstream` | `@matter/llm-pricing` (`workspace:*`) |
| `@matter/llm-pricing` | - |
| `@matter/llm-serving` | - |
| `@matter/matter-http-client` | - |
| `@matter/matter-server` | `@matter/agent-channel` (`workspace:*`)<br>`@matter/agent-channel-controller` (`workspace:*`)<br>`@matter/auth-host` (`workspace:*`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/comment-controller` (`workspace:*`)<br>`@matter/document-controller` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/identity-controller` (`workspace:*`)<br>`@matter/issue-controller` (`workspace:*`)<br>`@matter/mcp` (`workspace:*`)<br>`@matter/project-controller` (`workspace:*`)<br>`@matter/realtime-controller` (`workspace:*`)<br>`@matter/references-controller` (`workspace:*`)<br>`@matter/repo-docs` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/storage-sqlite` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/team-controller` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/mcp` | `@matter/agent-channel` (`workspace:*`)<br>`@matter/auth-host` (`workspace:*`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/blocks` (`workspace:*`)<br>`@matter/comment` (`workspace:*`)<br>`@matter/document` (`workspace:*`)<br>`@matter/events` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/identity-controller` (`workspace:*`)<br>`@matter/issue` (`workspace:*`)<br>`@matter/project` (`workspace:*`)<br>`@matter/saved-view` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/storage-sqlite` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/tool-issue` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/presence` | - |
| `@matter/project` | `@matter/blocks` (`workspace:*`)<br>`@matter/document` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/project-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/blocks` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/project` (`workspace:*`)<br>`@matter/saved-view` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/realtime-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/events` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/references` | `@matter/blocks` (`workspace:*`)<br>`@matter/storage` (`workspace:*`) |
| `@matter/references-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/blocks` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/repo-docs` | `@matter/document` (`workspace:*`)<br>`@matter/references` (`workspace:*`)<br>`@matter/storage` (`workspace:*`) |
| `@matter/saved-view` | `@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/storage` | - |
| `@matter/storage-sqlite` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@matter/storage` (`workspace:*`) |
| `@matter/sync-github` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@matter/issue` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/team` | `@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/team-controller` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-typert-protocol` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/identity` (`workspace:*`)<br>`@matter/matter-http-client` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/team` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`zod` (`4.6.6`) |
| `@matter/tool-issue` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-error` (`>=0.3.0-rc.1 <0.5.0`)<br>`@deepseek-ai/dsh-tools` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/issue` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/tool-project` | `@deepseek-ai/cordis` (`~4.3.0`)<br>`@deepseek-ai/dsh-error` (`>=0.3.0-rc.1 <0.5.0`)<br>`@deepseek-ai/dsh-tools` (`>=0.3.0-rc.2 <0.5.0`)<br>`@matter/authorize` (`workspace:*`)<br>`@matter/project` (`workspace:*`)<br>`@matter/storage` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`) |
| `@matter/ui-agent-channel` | `@deepseek-ai/schemastery` (`~3.20.0`)<br>`react` (`^19.3.1`) |
| `@matter/ui-appearance` | `@deepseek-ai/schemastery` (`~3.20.0`)<br>`react` (`^19.3.1`) |
| `@matter/ui-gateway` | `@deepseek-ai/schemastery` (`~3.20.0`)<br>`react` (`^19.3.1`) |
| `@matter/ui-llm` | `@matter/llm-controller` (`workspace:*`)<br>`@matter/llm-ledger` (`workspace:*`)<br>`@uiw/react-heat-map` (`^2.3.5`)<br>`react` (`^19.3.1`)<br>`recharts` (`^3.11.3`) |
| `@matter/ui-matter` | `@blocknote/core` (`0.57.0`)<br>`@blocknote/mantine` (`0.57.0`)<br>`@blocknote/react` (`0.57.0`)<br>`@mantine/core` (`8.3.11`)<br>`@mantine/hooks` (`8.3.11`)<br>`@matter/blocks` (`workspace:*`)<br>`@matter/client-data` (`workspace:*`)<br>`@matter/comment-controller` (`workspace:*`)<br>`@matter/document-controller` (`workspace:*`)<br>`@matter/identity-controller` (`workspace:*`)<br>`@matter/issue-controller` (`workspace:*`)<br>`@matter/project-controller` (`workspace:*`)<br>`@matter/realtime-controller` (`workspace:*`)<br>`@matter/references-controller` (`workspace:*`)<br>`@matter/saved-view` (`workspace:*`)<br>`@matter/team-controller` (`workspace:*`)<br>`@matter/vocab` (`workspace:*`)<br>`lucide-react` (`^1.94.0`)<br>`react` (`^19.3.1`) |
| `@matter/ui-right-rail` | `react` (`^19.3.1`) |
| `@matter/ui-workspace-hub` | `@matter/ui-right-rail` (`workspace:*`)<br>`react` (`^19.3.1`) |
| `@matter/vocab` | - |
