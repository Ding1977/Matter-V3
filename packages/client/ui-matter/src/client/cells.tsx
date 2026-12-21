/**
 * 行内展示件：状态、优先级、标签、负责人头像、相对时间。
 *
 * 列表行与详情属性区共用同一套（改这里两处一起变）。颜色走官方 alias token；
 * 头像与标签的圆点色是按名字/标签文本稳定散列的固定色板 —— 它们不表达状态语义，
 * 不该占用语义 token。
 *
 * @module @matter/ui-matter/client/cells
 */

import type { ReactNode } from "react"
import { PriorityIcon, StatusIcon, type IssueStatusIcon } from "./issue-icons.tsx"
import type { Translate } from "./locale.ts"
import { catalogLabelHex } from "./label-catalog.ts"
import css from "./cells.module.css"

/** 优先级档位（样例数据只用三档）。 */
export type IssuePriority = "low" | "medium" | "high"

/**
 * 状态列：图标 + 本地化名。
 * @param props - 状态、文案、是否只出图标。
 * @returns 状态列元素。
 */
export function StatusCell(props: {
  readonly status: IssueStatusIcon
  readonly t: Translate
  readonly iconOnly?: boolean
}): ReactNode {
  const label = props.t(`status_${props.status}`)
  return (
    <span className={css.cell} title={label} data-cell="status">
      <StatusIcon status={props.status} />
      {props.iconOnly === true ? null : <span>{label}</span>}
    </span>
  )
}

/**
 * 优先级列：信号条 + 本地化名。
 * @param props - 优先级、文案、是否只出图标。
 * @returns 优先级列元素。
 */
export function PriorityCell(props: {
  readonly priority: IssuePriority
  readonly t: Translate
  readonly iconOnly?: boolean
}): ReactNode {
  const label = props.t(`priority_${props.priority}`)
  return (
    <span className={css.cell} title={label} data-cell="priority">
      <PriorityIcon level={props.priority} />
      {props.iconOnly === true ? null : <span>{label}</span>}
    </span>
  )
}

/**
 * 把文本散列到固定色板下标。
 * @param text - 散列输入。
 * @param size - 色板长度。
 * @returns 下标。
 */
function slotOf(text: string, size: number): number {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) % 1_000_003
  }
  return hash % size
}

/** 头像色板（固定色，不参与主题切换）。 */
const AVATAR_COLORS: readonly string[] = [
  "#5b8def", "#8b6ce6", "#e0669a", "#e08a3c", "#3fa27a", "#4a9ec7",
]

/**
 * 负责人头像：圆形 + 首字母，颜色按姓名固定。
 * @param props - 姓名与直径。
 * @returns 头像元素，姓名为空时 `null`。
 */
export function AssigneeAvatar(props: { readonly name: string; readonly size?: number }): ReactNode {
  const name = props.name.trim()
  if (name === "") return null
  const size = props.size ?? 20
  const initial = [...name][0]?.toUpperCase() ?? "?"
  return (
    <span
      className={css.avatar}
      style={{
        width: `${String(size)}px`,
        height: `${String(size)}px`,
        background: AVATAR_COLORS[slotOf(name, AVATAR_COLORS.length)],
        fontSize: `${String(Math.max(9, Math.round(size * 0.5)))}px`,
      }}
      title={name}
      aria-label={name}
      data-cell="assignee"
    >
      {initial}
    </span>
  )
}

/** 标签圆点色板。 */
const TAG_COLORS: readonly string[] = [
  "#5b8def", "#8b6ce6", "#e0669a", "#e08a3c", "#3fa27a", "#4a9ec7",
]

/**
 * 标签组：逐枚胶囊。
 * @param props - 标签数组。
 * @returns 标签组元素，空数组时 `null`。
 */
export function TagChips(props: { readonly tags: readonly string[] }): ReactNode {
  if (props.tags.length === 0) return null
  return (
    <span className={css.tagRow} data-cell="tags">
      {props.tags.map((tag) => (
        <span key={tag} className={css.tag}>
          <span className={css.tagDot} style={{ background: catalogLabelHex(tag) }} aria-hidden="true" />
          {tag}
        </span>
      ))}
    </span>
  )
}

/** 相对时间的单位键。 */
type TimeUnit = "now" | "minutes" | "hours" | "days" | "months" | "years"

/**
 * 把毫秒差折算成单位与数量。
 * @param delta - 毫秒差（正数 = 过去）。
 * @returns 单位与数量。
 */
function bucketOf(delta: number): { readonly unit: TimeUnit; readonly n: number } {
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 1) return { unit: "now", n: 0 }
  if (minutes < 60) return { unit: "minutes", n: minutes }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { unit: "hours", n: hours }
  const days = Math.floor(hours / 24)
  if (days < 31) return { unit: "days", n: days }
  const months = Math.floor(days / 30)
  if (months < 12) return { unit: "months", n: months }
  return { unit: "years", n: Math.floor(months / 12) }
}

/**
 * 相对时间（精确时间进 `title`）。
 * @param props - ISO 时间、当前时刻与文案。
 * @returns 时间元素，不可解析时 `null`。
 */
export function RelativeTime(props: {
  readonly at: string
  readonly now: number
  readonly t: Translate
}): ReactNode {
  const ms = Date.parse(props.at)
  if (!Number.isFinite(ms)) return null
  const bucket = bucketOf(Math.max(0, props.now - ms))
  const unit = props.t(`time_${bucket.unit}`)
  const text = bucket.unit === "now" ? unit : `${String(bucket.n)}${unit}`
  return <span className={css.time} title={props.at} data-cell="time">{text}</span>
}
