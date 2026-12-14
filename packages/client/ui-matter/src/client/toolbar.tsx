/**
 * 列表工具条：搜索 + 状态筛选 + 密度切换。
 *
 * 三个控件都只改视图状态，不写数据：搜索按编号与标题做包含匹配，状态筛选是单值，
 * 密度切换影响行高。新建与批量动作要写端口，留到接 Remote 之后。
 *
 * ⚠️ 控件是原生元素而不是官方 primitives：primitives 在模块加载期就需要 dsh 运行时
 * （`window` / store），单测与静态预览都 import 不进来。视觉仍只消费 `--dsw-*` alias，
 * 与官方件的间距/圆角/字号同档。
 *
 * @module @matter/ui-matter/client/toolbar
 */

import type { CSSProperties, ReactNode } from "react"
import type { Translate } from "./locale.ts"
import type { SampleStatus } from "./issue-samples.ts"

/** 状态筛选值（`all` 表示不过滤）。 */
export type StatusFilter = SampleStatus | "all"

/** 工具条状态（由面板持有）。 */
export interface IssueToolbarState {
  readonly query: string
  readonly status: StatusFilter
  readonly compact: boolean
}

/** 工具条入参。 */
export interface IssueToolbarProps {
  readonly state: IssueToolbarState
  readonly onChange: (next: IssueToolbarState) => void
  readonly t: Translate
  /** 过滤后条数（显示在工具条右侧）。 */
  readonly matched: number
}

/** 筛选选项顺序。 */
const FILTERS: readonly StatusFilter[] = ["all", "todo", "in_progress", "done"]

/**
 * 搜索图标（16px，与 dsh 的图标槽同尺寸）。
 * @returns svg 元素。
 */
function SearchIcon(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flex: "0 0 auto" }}>
      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

/**
 * 筛选显示名。
 * @param value - 筛选值。
 * @param t - 文案。
 * @returns 显示文本。
 */
function filterLabel(value: StatusFilter, t: Translate): string {
  return value === "all" ? t("filterAll") : t(`status_${value}`)
}

/**
 * 列表工具条。
 * @param props - 状态、变更回调、文案与匹配条数。
 * @returns 工具条元素。
 */
export function IssueToolbar(props: IssueToolbarProps): ReactNode {
  const { state, onChange, t, matched } = props
  const set = (patch: Partial<IssueToolbarState>): void => onChange({ ...state, ...patch })

  return (
    <div style={BAR}>
      <label style={SEARCH}>
        <SearchIcon />
        <input
          type="search"
          value={state.query}
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchPlaceholder")}
          onChange={(event) => set({ query: event.currentTarget.value })}
          style={INPUT}
        />
      </label>
      <div style={PILLS} role="group" aria-label={t("filterAll")}>
        {FILTERS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={state.status === value}
            onClick={() => set({ status: value })}
            style={state.status === value ? PILL_ACTIVE : PILL}
          >
            {filterLabel(value, t)}
          </button>
        ))}
      </div>
      <div style={TAIL}>
        <span style={COUNT}>{t("matchedCount", { count: matched })}</span>
        <button
          type="button"
          aria-pressed={state.compact}
          onClick={() => set({ compact: !state.compact })}
          style={state.compact ? BUTTON_ACTIVE : BUTTON}
        >
          {state.compact ? t("densityCompact") : t("densityNormal")}
        </button>
      </div>
    </div>
  )
}

/** 工具条一行：搜索占剩余宽度，筛选与右侧信息不压缩。 */
const BAR: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  flexWrap: "wrap",
  width: "100%",
}

const SEARCH: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "6px",
  flex: "1 1 140px",
  minWidth: "120px",
  height: "28px",
  padding: "0 8px",
  boxSizing: "border-box",
  border: "0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1))",
  borderRadius: "var(--dsw-radius-xs, 4px)",
  background: "var(--dsw-alias-bg-layer-1)",
  color: "var(--dsw-alias-label-tertiary)",
}

const INPUT: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
  height: "100%",
  padding: 0,
  border: 0,
  outline: "none",
  background: "transparent",
  color: "var(--dsw-alias-label-primary)",
  fontFamily: "inherit",
  fontSize: "var(--dsh-content-font-size-secondary)",
  lineHeight: "inherit",
}

const PILLS: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }

const PILL: CSSProperties = {
  height: "24px",
  padding: "0 9px",
  border: "0.5px solid transparent",
  borderRadius: "999px",
  background: "transparent",
  color: "var(--dsw-alias-label-secondary)",
  fontFamily: "inherit",
  fontSize: "var(--dsh-content-font-size-secondary)",
  lineHeight: "inherit",
  cursor: "pointer",
}

const PILL_ACTIVE: CSSProperties = {
  ...PILL,
  border: "0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1))",
  background: "var(--dsw-alias-interactive-bg-active)",
  color: "var(--dsw-alias-label-primary)",
  fontWeight: 500,
}

const TAIL: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "8px", marginLeft: "auto" }

const COUNT: CSSProperties = {
  color: "var(--dsw-alias-label-secondary)",
  fontSize: "var(--dsh-content-font-size-secondary)",
  whiteSpace: "nowrap",
}

const BUTTON: CSSProperties = {
  height: "24px",
  padding: "0 8px",
  border: "0.5px solid var(--dsw-alias-border-l1)",
  borderRadius: "var(--dsw-radius-xs, 4px)",
  background: "transparent",
  color: "var(--dsw-alias-label-secondary)",
  fontFamily: "inherit",
  fontSize: "var(--dsh-content-font-size-secondary)",
  lineHeight: "inherit",
  cursor: "pointer",
}

const BUTTON_ACTIVE: CSSProperties = {
  ...BUTTON,
  background: "var(--dsw-alias-interactive-bg-active)",
  color: "var(--dsw-alias-label-primary)",
}
