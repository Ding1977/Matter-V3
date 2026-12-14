/**
 * 「工单」面板体：用 {@link ListTemplate} 渲染按状态分组的列表。
 *
 * 数据源尚未接线，本次只渲染固定样例，用于核对模板几何与 token 是否在真实
 * dsh 客户端里生效；端口接入与五个业务变体在后续切片完成。
 *
 * @module @matter/ui-matter/client/panel
 */

import type { ReactNode } from "react"
import { ListTemplate, type TemplateGroup, type TemplateRow } from "./templates/index.ts"
import type { Translate } from "./locale.ts"

/** 座位标准 props（本面板只用 `inputActions` 之外的几何，故只声明存在性）。 */
export interface PaneSlotProps {
  /** 会话作用域的引用动作；本面板暂不消费。 */
  readonly inputActions?: unknown
}

/** 状态分组（样例）：状态名、颜色 token、行。 */
interface StatusGroup {
  readonly key: string
  readonly label: string
  readonly color: string
  readonly rows: readonly SampleRow[]
}

/** 样例行：编号、标题、优先级、指派人。 */
interface SampleRow {
  readonly id: string
  readonly title: string
  readonly priority: string
  readonly assignee: string
}

const STATUS_GROUPS: readonly StatusGroup[] = [
  {
    key: "todo",
    label: "待办",
    color: "var(--dsw-alias-label-tertiary)",
    rows: [
      { id: "ISS-1", title: "模板几何在真实客户端里生效", priority: "高", assignee: "我" },
      { id: "ISS-2", title: "列表行高与留白对齐设计稿", priority: "中", assignee: "我" },
    ],
  },
  {
    key: "in_progress",
    label: "进行中",
    color: "var(--dsw-alias-state-business-primary)",
    rows: [{ id: "ISS-3", title: "接入 issue Remote 端口", priority: "高", assignee: "Agent" }],
  },
  {
    key: "done",
    label: "已完成",
    color: "var(--dsw-alias-state-success-primary)",
    rows: [{ id: "ISS-4", title: "Host 入口与 profile 装配", priority: "高", assignee: "我" }],
  },
]

/**
 * 状态圆点：模板的 `leading` 槽内容。
 * @param props - 语义色 token。
 * @returns 圆点元素。
 */
function StatusDot(props: { readonly color: string }): ReactNode {
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-block",
        width: "8px",
        height: "8px",
        borderRadius: "999px",
        background: props.color,
      }}
    />
  )
}

/**
 * 渲染一行样例。
 * @param row - 样例数据。
 * @returns 模板行。
 */
function rowOf(row: SampleRow): TemplateRow {
  return {
    key: row.id,
    leading: <StatusDot color="var(--dsw-alias-label-tertiary)" />,
    title: (
      <>
        <span style={{ color: "var(--dsw-alias-label-tertiary)", marginRight: "8px" }}>{row.id}</span>
        {row.title}
      </>
    ),
    trailing: (
      <>
        <span style={{ color: "var(--dsw-alias-label-secondary)", fontSize: "var(--dsh-content-font-size-secondary)" }}>
          {row.priority}
        </span>
        <span style={{ color: "var(--dsw-alias-label-secondary)", fontSize: "var(--dsh-content-font-size-secondary)" }}>
          {row.assignee}
        </span>
      </>
    ),
  }
}

/**
 * 面板体：标题 + 计数 + 按状态分组的行。
 * @param props - 座位 props 与文案。
 * @returns 面板元素。
 */
export function MatterIssuePanel(props: { readonly slot: PaneSlotProps; readonly t: Translate }): ReactNode {
  const groups: readonly TemplateGroup[] = STATUS_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    icon: <StatusDot color={group.color} />,
    count: group.rows.length,
    rows: group.rows.map(rowOf),
  }))
  const total = STATUS_GROUPS.reduce((sum, group) => sum + group.rows.length, 0)

  return (
    <ListTemplate
      title={props.t("title")}
      count={total}
      groups={groups}
      density="normal"
      containerProps={{ "data-matter-panel": "issue" }}
    />
  )
}
