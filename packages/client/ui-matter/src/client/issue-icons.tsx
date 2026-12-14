/**
 * 状态与优先级图标：圆形饼图套（状态）与信号条（优先级）。
 *
 * 图形是 Linear 形态的逐字移植：状态用「圆环 + 扇形填充」表示进度（待办空、进行中 1/4、
 * 完成打勾），优先级用三根信号条的亮格数表示高低。颜色只消费官方 alias token，
 * 尺寸固定 14px —— 列表行与详情属性共用同一枚，改这里两处一起变。
 *
 * @module @matter/ui-matter/client/issue-icons
 */

import type { ReactNode } from "react"
import css from "./issue-icons.module.css"

/** 本项目状态集合。 */
export type IssueStatusIcon = "todo" | "in_progress" | "done"

/**
 * 状态 → 颜色类。
 * @param status - 状态值。
 * @returns CSS Module 类名。
 */
function statusClass(status: IssueStatusIcon): string {
  switch (status) {
    case "in_progress": return css.statusInProgress
    case "done": return css.statusDone
    default: return css.statusTodo
  }
}

/**
 * 圆环 + 扇形（`fraction` 0 = 空，1 = 满）。
 * @param props - 占比与颜色类。
 * @returns svg 元素。
 */
function PieIcon(props: { readonly fraction: number; readonly className: string }): ReactNode {
  const clamped = Math.max(0, Math.min(props.fraction, 0.9999))
  const angle = clamped * 2 * Math.PI
  const x = 3.5 + 3.5 * Math.sin(angle)
  const y = 3.5 - 3.5 * Math.cos(angle)
  const largeArc = clamped > 0.5 ? 1 : 0
  return (
    <svg
      className={props.className}
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      role="img"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1" width="12" height="12" rx="6" stroke="currentColor" strokeWidth="1.5" />
      {clamped > 0 ? (
        <path
          fill="currentColor"
          stroke="none"
          d={`M 3.5,3.5 L3.5,0 A3.5,3.5 0 ${largeArc},1 ${x.toFixed(4)},${y.toFixed(4)} z`}
          transform="translate(3.5,3.5)"
        />
      ) : null}
    </svg>
  )
}

/**
 * 完成的实心勾。
 * @param props - 颜色类。
 * @returns svg 元素。
 */
function CheckIcon(props: { readonly className: string }): ReactNode {
  return (
    <svg className={props.className} width="14" height="14" viewBox="0 0 14 14" fill="currentColor" role="img" aria-hidden="true" focusable="false">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M7 0C3.13401 0 0 3.13401 0 7C0 10.866 3.13401 14 7 14C10.866 14 14 10.866 14 7C14 3.13401 10.866 0 7 0ZM11.101 5.10104C11.433 4.76909 11.433 4.23091 11.101 3.89896C10.7691 3.56701 10.2309 3.56701 9.89896 3.89896L5.5 8.29792L4.10104 6.89896C3.7691 6.56701 3.2309 6.56701 2.89896 6.89896C2.56701 7.2309 2.56701 7.7691 2.89896 8.10104L4.89896 10.101C5.2309 10.433 5.7691 10.433 6.10104 10.101L11.101 5.10104Z"
      />
    </svg>
  )
}

/**
 * 状态图标（待办空环 / 进行中 1/4 / 完成打勾）。
 * @param props - 状态值。
 * @returns 图标元素。
 */
export function StatusIcon(props: { readonly status: IssueStatusIcon }): ReactNode {
  const className = statusClass(props.status)
  return props.status === "done"
    ? <CheckIcon className={className} />
    : <PieIcon className={className} fraction={props.status === "in_progress" ? 0.25 : 0} />
}

/**
 * 三档优先级的信号条：统一灰色，靠亮格数区分（低 1 格 / 中 2 格 / 高 3 格）。
 * @param props - 优先级档位。
 * @returns 图标元素。
 */
export function PriorityIcon(props: { readonly level: "low" | "medium" | "high" }): ReactNode {
  const bars = (third: number, second: number, first: number): ReactNode => (
    <>
      <rect x="1.5" y="8" width="3" height="6" rx="1" fillOpacity={third} />
      <rect x="6.5" y="5" width="3" height="9" rx="1" fillOpacity={second} />
      <rect x="11.5" y="2" width="3" height="12" rx="1" fillOpacity={first} />
    </>
  )
  const fill = props.level === "high" ? bars(1, 1, 1) : props.level === "medium" ? bars(1, 1, 0.4) : bars(1, 0.4, 0.4)
  return (
    <svg
      className={css.priorityNeutral}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="currentColor"
      role="img"
      aria-hidden="true"
      focusable="false"
    >
      {fill}
    </svg>
  )
}
