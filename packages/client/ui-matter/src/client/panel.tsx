/**
 * 「工单」面板体：列表 ↔ 详情二态，任何宽度都不分栏。
 *
 * 切换是面板内的组件状态，不走 URL：右栏没有路由，列表与详情共用一个 pane 时
 * 用地址栏做真源必然打架。详情覆盖在列表之上，列表不卸载，返回时折叠与滚动都在。
 *
 * 行内顺序照 Linear：优先级 → 编号 → 状态 → 标题；行尾是标签、负责人、相对时间。
 * 行内的 checkbox 与右键菜单是数据操作入口，选自本地；接端口时只换取数处。
 *
 * @module @matter/ui-matter/client/panel
 */

import { useState, type ReactNode } from "react"
import { ListTemplate, type TemplateGroup, type TemplateRow } from "./templates/index.ts"
import { IssueDetail } from "./detail.tsx"
import { IssueToolbar, type IssueToolbarState } from "./toolbar.tsx"
import { AssigneeAvatar, PriorityCell, RelativeTime, StatusCell, TagChips } from "./cells.tsx"
import { StatusIcon } from "./issue-icons.tsx"
import type { Translate } from "./locale.ts"
import { SAMPLE_ISSUES, SAMPLE_NOW, type SampleIssue, type SampleStatus } from "./issue-samples.ts"

/** 座位标准 props（本面板只用几何，不消费会话动作）。 */
export interface PaneSlotProps {
  /** 会话引用的落地动作；本面板暂不消费。 */
  readonly inputActions?: unknown
}

/** 分组顺序（状态推进序）。 */
const STATUS_ORDER: readonly SampleStatus[] = ["todo", "in_progress", "done"]

/** 工具条初值（不筛选、不搜索、标准密度）。 */
const INITIAL_TOOLBAR: IssueToolbarState = { query: "", status: "all", compact: false }

/**
 * 渲染一行。
 * @param issue - 样例记录。
 * @param selected - 是否被勾选。
 * @param onSelect - 勾选回调。
 * @param t - 文案。
 * @returns 模板行。
 */
function rowOf(
  issue: SampleIssue,
  selected: boolean,
  onSelect: (checked: boolean) => void,
  t: Translate,
): TemplateRow {
  return {
    key: issue.id,
    // Linear 顺序：扫读先看轻重，再看编号，最后是状态。
    leading: (
      <>
        <PriorityCell priority={issue.priority} t={t} iconOnly />
        <span style={{ color: "var(--dsw-alias-label-tertiary)", fontSize: "var(--dsw-font-markdown-small-font-size)" }}>
          {issue.id}
        </span>
        <StatusCell status={issue.status} t={t} iconOnly />
      </>
    ),
    title: issue.title.trim() === "" ? t("untitled") : issue.title,
    trailing: (
      <>
        <TagChips tags={issue.labels} />
        <AssigneeAvatar name={issue.assignee} size={20} />
        <RelativeTime at={issue.updatedAt} now={SAMPLE_NOW} t={t} />
      </>
    ),
    checkbox: { checked: selected, label: issue.id, onChange: onSelect },
    selected,
    // 行内有 checkbox，整行不能再包一层 button（嵌套交互元素）。
    hit: "none",
    rowProps: { "data-issue-id": issue.id },
  }
}

/**
 * 按工具条过滤：状态单值 + 编号/标题包含匹配（大小写不敏感）。
 * @param toolbar - 工具条状态。
 * @returns 过滤后的记录。
 */
function filtered(toolbar: IssueToolbarState): readonly SampleIssue[] {
  const needle = toolbar.query.trim().toLowerCase()
  return SAMPLE_ISSUES.filter((issue) => {
    if (toolbar.status !== "all" && issue.status !== toolbar.status) return false
    if (needle === "") return true
    return issue.id.toLowerCase().includes(needle) || issue.title.toLowerCase().includes(needle)
  })
}

/**
 * 按状态分组。
 * @param issues - 已过滤的记录。
 * @param collapsed - 已折叠的分组键。
 * @param onToggle - 折叠切换。
 * @param selectedIds - 勾选集。
 * @param onSelect - 单行勾选回调。
 * @param t - 文案。
 * @returns 模板分组。
 */
function groupsOf(props: {
  readonly issues: readonly SampleIssue[]
  readonly collapsed: ReadonlySet<string>
  readonly onToggle: (key: string) => void
  readonly selectedIds: ReadonlySet<string>
  readonly onSelect: (id: string, checked: boolean) => void
  readonly t: Translate
}): readonly TemplateGroup[] {
  const { issues, collapsed, onToggle, selectedIds, onSelect, t } = props
  return STATUS_ORDER
    .map((status) => {
      const rows = issues.filter((issue) => issue.status === status)
      return {
        key: status,
        label: t(`status_${status}`),
        icon: <StatusIcon status={status} />,
        count: rows.length,
        collapsed: collapsed.has(status),
        onToggle: () => onToggle(status),
        rows: rows.map((issue) => rowOf(
          issue,
          selectedIds.has(issue.id),
          (checked) => onSelect(issue.id, checked),
          t,
        )),
        groupProps: { "data-group-key": status },
      }
    })
    .filter((group) => group.count > 0)
}

/**
 * 面板体：工具条 + 列表，或覆盖其上的详情。
 * @param props - 座位 props 与文案。
 * @returns 面板元素。
 */
export function MatterIssuePanel(props: { readonly slot: PaneSlotProps; readonly t: Translate }): ReactNode {
  const { t } = props
  const [activeId, setActiveId] = useState<string | undefined>(undefined)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [toolbar, setToolbar] = useState<IssueToolbarState>(INITIAL_TOOLBAR)
  const showingDetail = activeId !== undefined

  const toggleGroup = (key: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const select = (id: string, checked: boolean): void => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const visible = filtered(toolbar)
  const groups = groupsOf({ issues: visible, collapsed, onToggle: toggleGroup, selectedIds, onSelect: select, t })

  return (
    <>
      <div hidden={showingDetail}>
        <ListTemplate
          title={t("title")}
          count={visible.length}
          toolbar={<IssueToolbar state={toolbar} onChange={setToolbar} t={t} matched={visible.length} />}
          groups={groups}
          density={toolbar.compact ? "compact" : "normal"}
          onRowClick={setActiveId}
          state={visible.length === 0 ? "empty" : "ready"}
          empty={t("empty")}
          containerProps={{ "data-matter-panel": "issue" }}
        />
      </div>
      {activeId === undefined
        ? null
        : <IssueDetail issueId={activeId} onBack={() => setActiveId(undefined)} t={t} />}
    </>
  )
}
