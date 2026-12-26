/**
 * 详情页面模板（唯一一个）：页头 + 字段行 + 主区/侧栏两栏 + 三态。
 *
 * ## 模板 / 变体边界
 *
 * - **模板元素**（本文件 + `detail-template.module.css`）：页头几何、字段行骨架
 *   （标签列 / 值列 / 行高）、两栏分栏与栏间距、区块标题、三态位置。
 * - **业务自有**（变体传入）：字段值、主区内容、侧栏区块、页头操作、数据源。
 *   变体只填插槽，不复制模板样式。
 *
 * 列表模板拥有「多条记录的浏览」，本模板拥有「一条记录的通读」；两者不互相嵌套。
 *
 * ## DOM 锚点（供门禁与真机核查，不是可视元素）
 *
 * `data-ui-template="header"`、`data-ui-template="fields"`、`data-ui-template="body"`、
 * `data-ui-template="aside"`、`data-ui-template="state"`。
 *
 * @module @matter/ui-matter/client/templates/detail-template
 */

import type { CSSProperties, ReactNode } from "react"
import css from "./detail-template.module.css"

/** 一个字段行：标签 + 值（值为节点，业务决定用图标、标签还是文本）。 */
export interface TemplateField {
  /** 字段身份（标签文案通常由业务从字典取）。 */
  readonly key: string
  /** 字段标签。 */
  readonly label: ReactNode
  /** 字段值；`undefined` 时渲染空占位，保持行高。 */
  readonly value?: ReactNode
  /** 值是否可交互（按钮语义）。 */
  readonly interactive?: boolean
  /** 属性管理行：显示类型图标与悬停行状态（管理菜单由业务标签自带）。 */
  readonly rowMenu?: boolean
}

/** 一个侧栏区块：标题 + 内容。 */
export interface TemplateSection {
  /** 区块身份。 */
  readonly key: string
  /** 区块标题（业务给文案）。 */
  readonly title: ReactNode
  /** 区块内容。 */
  readonly content: ReactNode
  /** 区块右上角的操作位。 */
  readonly action?: ReactNode
}

/** 详情取数态（互斥；error 不伪装 empty）。 */
export type TemplateDetailState = "ready" | "loading" | "empty" | "error"

/** 详情模板入参。 */
export interface IssueDetailTemplateProps {
  /** 页面标题（记录标题或编号）。 */
  readonly title?: ReactNode
  /** 标题前的状态/类型标记。 */
  readonly leading?: ReactNode
  /** 标题后的元信息（编号、时间等）。 */
  readonly meta?: ReactNode
  /** Put metadata on a second line under the title instead of beside it. */
  readonly metaBelowTitle?: boolean
  /** 页头右侧操作区。 */
  readonly actions?: ReactNode
  /** 字段行（键值对）。 */
  readonly fields?: readonly TemplateField[]
  /** 主区内容（正文、活动流等）。 */
  readonly body?: ReactNode
  /** 侧栏区块；为空时不渲染侧栏列。 */
  readonly aside?: readonly TemplateSection[]
  /** 取数态。 */
  readonly state?: TemplateDetailState
  /** 加载态节点。 */
  readonly loading?: ReactNode
  /** 空态节点。 */
  readonly empty?: ReactNode
  /** 错误态节点。 */
  readonly error?: ReactNode
  /** 透传给根容器的 `data-*`。 */
  readonly containerProps?: Readonly<Record<string, string>>
  /** owner 附加 className。 */
  readonly className?: string
  /** 根容器内联样式（仅几何覆盖）。 */
  readonly style?: CSSProperties
}

/**
 * 页头：前导标记 + 标题 + 元信息 + 操作位。
 * @param props - 页头各槽位。
 * @returns 页头元素，或全空时的 null。
 */
function DetailHeader(props: {
  readonly title?: ReactNode
  readonly leading?: ReactNode
  readonly meta?: ReactNode
  readonly metaBelowTitle?: boolean
  readonly actions?: ReactNode
}): ReactNode {
  const { title, leading, meta, metaBelowTitle, actions } = props
  if (title === undefined && leading === undefined && actions === undefined) return null
  return (
    <header className={css.header} data-ui-template="header">
      {metaBelowTitle === true
        ? (
          <div className={css.titleRow} data-meta-below="true">
            {leading === undefined ? null : <span className={css.leading}>{leading}</span>}
            <div className={css.titleGroup}>
              {title === undefined ? null : <h1 className={css.title}>{title}</h1>}
              {meta === undefined ? null : <span className={`${css.meta} ${css.metaBelow}`}>{meta}</span>}
            </div>
          </div>
        )
        : (
          <div className={css.titleRow}>
            {leading === undefined ? null : <span className={css.leading}>{leading}</span>}
            {title === undefined ? null : <h1 className={css.title}>{title}</h1>}
            {meta === undefined ? null : <span className={css.meta}>{meta}</span>}
          </div>
        )}
      {actions === undefined ? null : <div className={css.actions}>{actions}</div>}
    </header>
  )
}

/** Display style for the property fields list. */
export type DetailFieldsDisplay = "standard" | "compact"

/**
 * 字段区：标签列 + 值列；值缺失时保留行高，避免下方内容跳动。
 * @param props - 字段行与显示方式。
 * @returns 字段区元素，或空数组时的 null。
 */
export function DetailFields(props: {
  readonly fields?: readonly TemplateField[]
  readonly display?: DetailFieldsDisplay
}): ReactNode {
  const fields = props.fields
  if (fields === undefined || fields.length === 0) return null
  const display = props.display ?? "standard"
  return (
    <dl
      className={display === "compact" ? `${css.fields} ${css.fieldsCompact}` : css.fields}
      data-ui-template="fields"
      data-properties-display={display}
    >
      {fields.map((field) => (
        <div
          className={css.fieldRow}
          key={field.key}
          data-prop={field.key}
          data-interactive={field.interactive === true ? "true" : "false"}
          data-property-row={field.rowMenu === true ? "true" : undefined}
        >
          <dt className={css.fieldLabel}>{field.label}</dt>
          <dd className={css.fieldValue}>{field.value ?? <span className={css.fieldEmpty}>—</span>}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * 侧栏：一串区块，每块带标题与可选操作。
 * @param props - 区块列表。
 * @returns 侧栏元素，或空数组时的 null。
 */
function DetailAside(props: { readonly sections?: readonly TemplateSection[] }): ReactNode {
  const sections = props.sections
  if (sections === undefined || sections.length === 0) return null
  return (
    <aside className={css.aside} data-ui-template="aside">
      {sections.map((section) => (
        <section className={css.section} key={section.key} data-section={section.key}>
          <div className={css.sectionHead}>
            <h2 className={css.sectionTitle}>{section.title}</h2>
            {section.action === undefined ? null : <div className={css.sectionAction}>{section.action}</div>}
          </div>
          <div className={css.sectionBody}>{section.content}</div>
        </section>
      ))}
    </aside>
  )
}

/**
 * 详情页面模板：页头 + 字段 + 主区/侧栏。
 * @param props - 页头、字段、两栏内容与三态。
 * @returns 详情页面元素。
 */
export function IssueDetailTemplate(props: IssueDetailTemplateProps): ReactNode {
  const {
    title, leading, meta, metaBelowTitle, actions, fields, body, aside,
    state = "ready", loading, empty, error, containerProps, className, style,
  } = props
  const rootClass = [css.root, className ?? ""].filter((part) => part !== "").join(" ")

  if (state !== "ready") {
    const node = state === "loading" ? loading : state === "error" ? error : empty
    return (
      <section className={rootClass} data-ui-template="detail" data-state={state} {...(containerProps ?? {})}>
        <DetailHeader title={title} leading={leading} meta={meta} metaBelowTitle={metaBelowTitle} actions={actions} />
        <div className={css.state} data-ui-template="state">{node}</div>
      </section>
    )
  }

  const hasAside = aside !== undefined && aside.length > 0
  const layoutClass = hasAside ? css.layout : `${css.layout} ${css.layoutSingle}`

  return (
    <section className={rootClass} data-ui-template="detail" data-state="ready" style={style} {...(containerProps ?? {})}>
      <DetailHeader title={title} leading={leading} meta={meta} metaBelowTitle={metaBelowTitle} actions={actions} />
      <DetailFields fields={fields} />
      <div className={layoutClass}>
        <div className={css.main} data-ui-template="body">{body}</div>
        <DetailAside sections={aside} />
      </div>
    </section>
  )
}
