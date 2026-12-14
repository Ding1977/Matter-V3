/**
 * 工单样例行。数据源尚未接线：这里只在渲染层提供可点开的静态记录，用于核对
 * 模板几何与列表↔详情切换；接 Remote 端口时整份文件删除。
 *
 * @module @matter/ui-matter/client/issue-samples
 */

/** 工单状态（样例集合）。 */
export type SampleStatus = "todo" | "in_progress" | "done"

/** 优先级档位（三档，与信号条图形一一对应）。 */
export type SamplePriority = "low" | "medium" | "high"

/** 相对时间的基准时刻：固定值，保证截图与用例可复现。 */
export const SAMPLE_NOW = Date.parse("2026-12-14T18:00:00+08:00")

/** 一条样例工单。 */
export interface SampleIssue {
  readonly id: string
  readonly title: string
  readonly status: SampleStatus
  readonly priority: SamplePriority
  readonly assignee: string
  readonly area: string
  readonly labels: readonly string[]
  /** 正文（Markdown 子集：空行分段、`## ` 小标题）。 */
  readonly md: string
  readonly createdAt: string
  readonly updatedAt: string
}

export const SAMPLE_ISSUES: readonly SampleIssue[] = [
  {
    id: "ISS-1",
    title: "模板几何在真实客户端里生效",
    status: "todo",
    priority: "high",
    assignee: "我",
    area: "前端",
    labels: ["模板", "P3.5"],
    md: "列表与详情的行高、留白、字号档都在真实 token 下核对过。\n\n## 判据\n\n- `data-ui-template=\"detail-frame\"` 存在\n- 属性区行盒 24px",
    createdAt: "2026-12-05T09:00:00+08:00",
    updatedAt: "2026-12-14T11:00:00+08:00",
  },
  {
    id: "ISS-2",
    title: "列表行高与留白对齐设计稿",
    status: "todo",
    priority: "medium",
    assignee: "我",
    area: "前端",
    labels: ["模板"],
    md: "行高 normal 44 / compact 32，左右 24px 呼吸，行间不画发丝线。",
    createdAt: "2026-12-06T09:00:00+08:00",
    updatedAt: "2026-12-13T16:30:00+08:00",
  },
  {
    id: "ISS-3",
    title: "接入 issue Remote 端口",
    status: "in_progress",
    priority: "high",
    assignee: "Agent",
    area: "API",
    labels: ["Remote"],
    md: "用 `matterIssues.list` 替换样例数据，读面只回 `md`。",
    createdAt: "2026-11-28T09:00:00+08:00",
    updatedAt: "2026-12-14T09:20:00+08:00",
  },
  {
    id: "ISS-4",
    title: "Host 入口与 profile 装配",
    status: "done",
    priority: "high",
    assignee: "我",
    area: "Host",
    labels: ["装配"],
    md: "四个包都有 `lib/host.js`，隔离 `DSH_HOME` 可启动。",
    createdAt: "2026-11-20T09:00:00+08:00",
    updatedAt: "2026-12-11T14:00:00+08:00",
  },
]

/** 状态中文名。 */
export const STATUS_LABELS: Readonly<Record<SampleStatus, string>> = {
  todo: "待办",
  in_progress: "进行中",
  done: "已完成",
}

/**
 * 按 id 找样例工单。
 * @param id - 工单 id。
 * @returns 找到的记录，或 `undefined`（详情模板据此进 none 态）。
 */
export function findSampleIssue(id: string): SampleIssue | undefined {
  return SAMPLE_ISSUES.find((issue) => issue.id === id)
}
