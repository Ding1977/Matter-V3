/**
 * 工单详情变体：填 {@link DetailTemplate} 的顶栏、标题、属性与正文插槽。
 *
 * 变体不建页面骨架 —— 四态容器、分区锚点、字号档与属性行几何全归模板。
 * 属性值用列表同一套展示件（状态图标、优先级信号条、头像、标签胶囊、相对时间），
 * 两页因此不可能出现「同一个字段两种画法」。
 *
 * @module @matter/ui-matter/client/detail
 */

import { useCallback, type ReactNode } from "react"
import { DetailTemplate, type DetailPropertyRowSpec } from "./templates/index.ts"
import { AssigneeAvatar, PriorityCell, RelativeTime, StatusCell, TagChips } from "./cells.tsx"
import type { Translate } from "./locale.ts"
import { SAMPLE_NOW, findSampleIssue, type SampleIssue } from "./issue-samples.ts"

/** 详情变体入参。 */
export interface IssueDetailProps {
  /** 要展示的工单 id。 */
  readonly issueId: string
  /** 返回列表。 */
  readonly onBack: () => void
  /** 文案。 */
  readonly t: Translate
}

/**
 * 返回箭头（14px，与顶栏按钮同档）。
 * @returns svg 元素。
 */
function ChevronLeft(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M8.75 2.5 4.25 7l4.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * 更多（三个点）。
 * @returns svg 元素。
 */
function Ellipsis(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <circle cx="3" cy="7" r="1.2" />
      <circle cx="7" cy="7" r="1.2" />
      <circle cx="11" cy="7" r="1.2" />
    </svg>
  )
}

/**
 * 把 Markdown 子集渲染成节点：空行分段、`## ` 小标题、`- ` 列表、行内代码与强调。
 * @param md - 正文文本。
 * @returns 块节点。
 */
function renderMarkdown(md: string): ReactNode {
  const blocks: ReactNode[] = []
  let list: string[] = []
  let key = 0

  const flushList = (): void => {
    if (list.length === 0) return
    blocks.push(<ul key={`ul-${String(key++)}`} style={{ margin: "0 0 8px", paddingLeft: "20px" }}>
      {list.map((item, index) => <li key={`li-${String(index)}`}>{inline(item)}</li>)}
    </ul>)
    list = []
  }

  for (const line of md.split("\n")) {
    if (line.startsWith("## ")) {
      flushList()
      blocks.push(<h2 key={`h2-${String(key++)}`}>{inline(line.slice(3))}</h2>)
      continue
    }
    if (line.startsWith("- ")) {
      list.push(line.slice(2))
      continue
    }
    flushList()
    if (line.trim() !== "") blocks.push(<p key={`p-${String(key++)}`}>{inline(line)}</p>)
  }
  flushList()
  return <>{blocks}</>
}

/**
 * 行内 Markdown：`` `code` `` 与 `**强调**`。
 * @param text - 一行文本。
 * @returns 节点。
 */
function inline(text: string): ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter((part) => part !== "")
  return (
    <>
      {parts.map((part, index) => {
        const key = `${String(index)}-${part.slice(0, 12)}`
        if (part.startsWith("`") && part.endsWith("`")) {
          return (
            <code
              key={key}
              style={{
                padding: "1px 4px",
                borderRadius: "4px",
                background: "var(--dsw-alias-bg-layer-2)",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                fontSize: "0.92em",
              }}
            >
              {part.slice(1, -1)}
            </code>
          )
        }
        if (part.startsWith("**") && part.endsWith("**")) {
          return <strong key={key}>{part.slice(2, -2)}</strong>
        }
        return <span key={key}>{part}</span>
      })}
    </>
  )
}

/**
 * 工单详情：四态由模板持有，`load` 返回 `undefined` 时进 none 态。
 * @param props - 工单 id、返回回调与文案。
 * @returns 详情元素。
 */
export function IssueDetail(props: IssueDetailProps): ReactNode {
  const { issueId, onBack, t } = props
  // 模板按 `load` 的引用重新取数：必须稳定，否则每次渲染都重取。
  const load = useCallback(() => findSampleIssue(issueId), [issueId])
  const backLabel = t("backToList")

  return (
    <DetailTemplate<SampleIssue>
      resourceKey={issueId}
      load={load}
      loading={<span>{t("loading")}</span>}
      none={<span>{t("none")}</span>}
      error={(retry) => (
        <span>
          {t("error")}
          <button type="button" onClick={retry} style={RETRY_BUTTON}>{t("retry")}</button>
        </span>
      )}
      topbar={({ data }) => (
        <>
          <button type="button" onClick={onBack} aria-label={backLabel} style={ICON_BUTTON}>
            <ChevronLeft />
          </button>
          <nav aria-label={backLabel} style={{ display: "inline-flex", alignItems: "center", gap: "2px" }}>
            <button type="button" onClick={onBack} style={CRUMB_LINK}>{t("title")}</button>
            <span aria-hidden="true">/</span>
            <span style={{ color: "var(--dsw-alias-label-primary)" }}>{data?.id ?? t("untitled")}</span>
          </nav>
          <button type="button" aria-label={t("more")} style={{ ...ICON_BUTTON, marginLeft: "auto" }}>
            <Ellipsis />
          </button>
        </>
      )}
      title={({ data }) => <h1>{data.title}</h1>}
      properties={({ data }) => ({ heading: t("properties"), rows: rowsOf(data, t) })}
      body={({ data }) => ({
        content: renderMarkdown(data.md),
        attrs: { "data-matter-body": data.id },
      })}
      containerProps={{ "data-matter-panel": "issue-detail" }}
    />
  )
}

/** 顶栏图标按钮：与顶栏同一行高，无边框。 */
const ICON_BUTTON = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: "22px",
  height: "22px",
  padding: 0,
  border: 0,
  borderRadius: "var(--dsw-radius-xs, 4px)",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
} as const

/** 面包屑里的可点段。 */
const CRUMB_LINK = {
  padding: 0,
  border: 0,
  background: "transparent",
  color: "inherit",
  font: "inherit",
  cursor: "pointer",
} as const

/** 重试按钮。 */
const RETRY_BUTTON = {
  marginLeft: "8px",
  border: "0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1))",
  borderRadius: "4px",
  background: "transparent",
  color: "var(--dsw-alias-label-primary)",
  font: "inherit",
  padding: "2px 8px",
  cursor: "pointer",
} as const

/**
 * 属性行：状态、优先级、指派给、区域、标签、创建与更新。
 * @param data - 工单记录。
 * @param t - 文案。
 * @returns 行规格。
 */
function rowsOf(data: SampleIssue, t: Translate): readonly DetailPropertyRowSpec[] {
  return [
    { key: "status", label: t("propStatus"), value: <StatusCell status={data.status} t={t} /> },
    { key: "priority", label: t("propPriority"), value: <PriorityCell priority={data.priority} t={t} /> },
    {
      key: "assignee",
      label: t("propAssignee"),
      value: (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <AssigneeAvatar name={data.assignee} size={18} />
          {data.assignee}
        </span>
      ),
    },
    { key: "area", label: t("propArea"), value: data.area },
    { key: "tags", label: t("propLabels"), value: <TagChips tags={data.labels} /> },
    {
      key: "created",
      label: t("propCreated"),
      value: <RelativeTime at={data.createdAt} now={SAMPLE_NOW} t={t} />,
      readOnly: true,
    },
    {
      key: "updated",
      label: t("propUpdated"),
      value: <RelativeTime at={data.updatedAt} now={SAMPLE_NOW} t={t} />,
      readOnly: true,
    },
  ]
}
