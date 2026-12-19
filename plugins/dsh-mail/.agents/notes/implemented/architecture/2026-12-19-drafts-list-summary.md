# Agent Note: 邮件草稿列表摘要载荷

Status: implemented

## Problem

`drafts/list` 与 `mail_list_drafts` 每项返回完整 `Draft`，包含最大 500 块、1,000,000 字符的 `blocks` 与最多 500,000 字符的派生 `body`。一页 50 份草稿的响应被块树和全文主导，而列表只显示主题、地址、修订、状态与更新时间，打开后才渲染正文预览。

## Decision

**列表返回投影摘要，完整草稿按需读取。** `DraftSummary` 保留列表与元数据字段（含附件元信息）并增加 `preview`：由派生 `body` 折叠空白并截断到 280 字符，不解析 `blocks_json`。`MailService.listDrafts` 返回 `Page<DraftSummary>`，HTTP `drafts/list` 与 `mail_list_drafts` 透传该摘要；`drafts/get`、`mail_get_draft`、创建/更新/复制、附件变更与 `requestSend` 仍读取或返回完整 `Draft`/快照，块树真源、渲染器、编辑器与发送格式不变。`CachedMail` 草稿列表只保存摘要，点击草稿时调用 `drafts/get` 取得完整草稿后渲染 `draftPreview`，加载时显示阅读区骨架，失败回到列表并提示；独立 `Drafts` 视图保留列表摘要与打开时 `drafts/get` 的既有路径。工具 `mail_list_drafts` 输出 schema 同步改为摘要，模型需要全文时调用 `mail_get_draft`。

## Alternatives considered

- **只去掉 `blocks` 并保留完整 `body`。** 放弃。长草稿列表仍携带全文；列表界面不需要正文，`preview` 足够，全文由 `drafts/get` 提供。
- **保留列表 `blocks` 但仅压缩或截断 JSON。** 放弃。截断块树不是可渲染或可校验的合法投影，调用方可能误当作完整内容；摘要字段语义明确。
- **在列表返回完整 `Draft` 并依赖 HTTP 压缩。** 放弃。压缩减轻传输但服务端序列化、浏览器解析与内存仍按完整块树付费，且工具输出也携带全文。

## Consequences

- 回归测试见 `plugins/dsh-mail/test/drafts-list.test.ts` 与 `test/blocks.test.ts`：列表无 `blocks`/`body`、含必需元数据与 `preview`，空草稿与旧纯文本草稿摘要为空或派生，`drafts/get`/工具仍返回完整块树，发送请求快照含块树，HTTP 列表响应不含块树文本。
- 旧 HTTP 消费者与模型若从 `drafts/list`/`mail_list_drafts` 读 `blocks` 或完整 `body`，需改调 `drafts/get`/`mail_get_draft`；仓库内前后端、测试与工具已同步。
- 打开草稿多一次 `drafts/get` 请求；列表响应不再随块树与正文大小增长。
