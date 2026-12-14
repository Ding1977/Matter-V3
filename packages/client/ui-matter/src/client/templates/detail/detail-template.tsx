/**
 * 详情页面模板（唯一一个）：四态互斥状态机 + L1 frame + L2 四分区（topbar / title /
 * properties / state）+ 正文插槽。
 *
 * ## 模板 / 变体边界
 *
 * - **模板元素**（本文件 + module.css）：四态互斥（loading / found / none / error，
 *   error 不伪装 none）、L1 frame、L2 分区、主角字号档、属性区几何档、正文列宽。
 * - **业务自有**（变体注入）：顶栏按钮与面包屑、标题文本、属性行内容、正文节点、
 *   三态文案与重试按钮文案。变体只填插槽，不自建页面骨架。
 *
 * ## props 纪律
 *
 * 模板只认「资源 + 插槽」：`resourceKey` / `load` / 五个渲染插槽 / 三态节点。
 * 不出现任何业务 id、业务字段定义或业务数据。
 *
 * ## 正文为什么是节点而不是块数组
 *
 * 新树的正文归模板（模板直接持有编辑器，`body` 只给块）。本切片还没有编辑器包，
 * 正文暂以渲染节点传入，`DetailBodySpec.content` 就是那个过渡位。接编辑器时把
 * `content` 换成块数组、由模板渲染编辑器——调用方从「给节点」改为「给块」。
 *
 * ## DOM 锚点（供门禁与真机核查，不是可视元素）
 *
 * `data-ui-template="detail-frame"`（L1）、`data-ui-template="detail"`（page）、
 * `data-detail-state`（四态）、`data-detail-region`（L2：topbar / title / properties / state）、
 * `data-detail-unit`（L3：body / property / properties-body / properties-head /
 * properties-actions / property-value-trigger）。
 *
 * @module @matter/ui-matter/client/templates/detail/detail-template
 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import css from "./detail-template.module.css"

/** 详情四态（互斥，同一时刻只渲染一支）。 */
export type DetailState = "loading" | "found" | "none" | "error"

/**
 * 一条属性行的展示规格。
 *
 * 模板只认槽，不认业务字段：名称/值由变体给，行骨架、列宽、行高、字号档归模板。
 * `gutter` 不传也占位，否则未传槽的一侧文字轴会整体左移一个槽宽。
 */
export interface DetailPropertyRowSpec {
  /** 稳定键（React key 与 `data-prop`）。 */
  readonly key: string
  /** 名称列内容。 */
  readonly label: ReactNode
  /** 值列内容。 */
  readonly value: ReactNode
  /** 行首 16px 槽（类型图标）；不传 = 空槽，几何仍占位。 */
  readonly gutter?: ReactNode
  /** 行尾槽；`readOnly` 时不渲染该列。 */
  readonly trailing?: ReactNode
  /** 只读行：3 列，值列起点不变。 */
  readonly readOnly?: boolean
  /** 名称全文（长名被省略号截断时由 `title` 给出）。 */
  readonly titleText?: string
  /** 业务 DOM 锚点（`data-*`）；不参与几何。 */
  readonly attrs?: Readonly<Record<string, string | undefined>>
}

/** 属性区入参：分区头 + 行骨架归模板，变体只填行内容。 */
export interface DetailPropertiesProps {
  /** 分区头文案（变体给字典里的串，模板不写死「属性」）。 */
  readonly heading: string
  /** 行（顺序即展示顺序）。 */
  readonly rows: readonly DetailPropertyRowSpec[]
  /** 分区头右侧动作；不传 = 无动作区。 */
  readonly actions?: ReactNode
  /** 行列表之后的入口。 */
  readonly footer?: ReactNode
  /** 收起态：内容卸载，分区头去掉与内容之间的间隔。 */
  readonly collapsed?: boolean
  /** 收起按钮 `aria-controls` 指向的内容 id。 */
  readonly bodyId?: string
}

/**
 * 一条属性行：行首槽 + 名称 + 值 + 行尾槽。
 * @param props - 行规格。
 * @returns 行元素。
 */
export function DetailPropertyRow(props: { readonly row: DetailPropertyRowSpec }): ReactNode {
  const { row } = props
  return (
    <div
      className={css.propRow}
      data-detail-unit="property"
      data-prop={row.key}
      data-readonly={row.readOnly === true ? "true" : undefined}
      {...(row.attrs ?? {})}
    >
      <span className={css.propGutter} aria-hidden="true">{row.gutter}</span>
      <dt className={css.propLabel} data-property-label="" title={row.titleText}>{row.label}</dt>
      <dd className={css.propValue}>{row.value}</dd>
      {row.readOnly === true ? null : <span className={css.propTrailing} aria-hidden="true">{row.trailing}</span>}
    </div>
  )
}

/**
 * L2 属性区：分区头 + 行列表 + 行尾入口。
 * @param props - 分区头文案、行、动作、页脚、收起态。
 * @returns 属性区内容元素（外层 `.properties` 容器由 {@link DetailTemplate} 提供）。
 */
export function DetailProperties(props: DetailPropertiesProps): ReactNode {
  return (
    <div data-detail-unit="properties-body">
      <div
        className={css.propSectionHead}
        data-detail-unit="properties-head"
        data-collapsed={props.collapsed === true ? "true" : undefined}
      >
        <h2 className={css.propSectionLabel}>{props.heading}</h2>
        {props.actions === undefined
          ? null
          : <div className={css.propSectionActions} data-detail-unit="properties-actions">{props.actions}</div>}
      </div>
      {/* 收起态卸载行列表（不是 display:none）：行上挂着编辑入口，藏在 DOM 里会被判据数进去。 */}
      <div id={props.bodyId} hidden={props.collapsed === true}>
        {props.collapsed === true ? null : (
          <dl className={css.propList}>
            {props.rows.map((row) => <DetailPropertyRow key={row.key} row={row} />)}
          </dl>
        )}
        {props.footer === undefined || props.collapsed === true
          ? null
          : <div className={css.propFooter}>{props.footer}</div>}
      </div>
    </div>
  )
}

/** 模板持有的容器引用（导轨与正文定位用）。 */
export interface DetailRefs {
  readonly frameRef: RefObject<HTMLDivElement | null>
  readonly pageRef: RefObject<HTMLElement | null>
  readonly bodyRef: RefObject<HTMLElement | null>
}

/** 正文内容规格。 */
export interface DetailBodySpec {
  /** 正文节点（Markdown 渲染结果；接编辑器后改为块数据）。 */
  readonly content: ReactNode
  /** 正文容器的业务 DOM 锚点。 */
  readonly attrs?: Readonly<Record<string, string | undefined>>
}

/** 内容插槽的入参：已取到的数据 + 容器引用。 */
export interface DetailSlot<T> {
  readonly data: T
  readonly refs: DetailRefs
}

/** 详情模板入参（只认资源 + 插槽）。 */
export interface DetailTemplateProps<T> {
  /** 资源标识：变化即重取（切 id / 切记录）。 */
  readonly resourceKey: string
  /** 取数：返回 `undefined` = none（不存在），抛错 = error（取数失败）。两者互不替代。 */
  readonly load: () => Promise<T | undefined> | T | undefined
  /** L2 顶栏内容（返回 / 面包屑 / 更多）。 */
  readonly topbar?: (slot: { readonly data: T | undefined }) => ReactNode
  /** L2 标题区内容：变体渲染主角 `<h1>`。 */
  readonly title?: (slot: DetailSlot<T>) => ReactNode
  /** L2 属性区行（模板渲染分区头与行骨架）。 */
  readonly properties?: (slot: DetailSlot<T>) => DetailPropertiesProps
  /** L2 正文（found 唯一挂载点）。 */
  readonly body?: (slot: DetailSlot<T>) => DetailBodySpec
  /** loading 态内容（模板给容器）。 */
  readonly loading?: ReactNode
  /** none 态内容（业务文案，模板不写「不存在」）。 */
  readonly none?: ReactNode
  /** error 态内容；入参是模板的重试回调。 */
  readonly error?: (retry: () => void) => ReactNode
  /** 透传给 L1 page 的 data-*（业务契约锚点）。 */
  readonly containerProps?: Readonly<Record<string, string>>
  /** 透传给正文 article 的 data-*。 */
  readonly bodyProps?: Readonly<Record<string, string>>
  /** owner 附加 className。 */
  readonly className?: string
}

/**
 * 详情页面模板：四态互斥 + 分区骨架 + 插槽。
 * @param props - 资源、取数回调、四个内容插槽与三态节点。
 * @returns 详情页面元素。
 */
export function DetailTemplate<T>(props: DetailTemplateProps<T>): ReactNode {
  const {
    resourceKey, load, topbar, title, properties, body,
    loading, none, error, containerProps, bodyProps, className,
  } = props
  const [data, setData] = useState<T | undefined>(undefined)
  const [state, setState] = useState<DetailState>("loading")
  const [epoch, setEpoch] = useState(0)
  const frameRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLElement>(null)
  const refs: DetailRefs = { frameRef, pageRef, bodyRef }
  const retry = (): void => setEpoch((value) => value + 1)

  useEffect(() => {
    let alive = true
    setData(undefined) // 切 id / 重试先清旧数据，杜绝「上一条内容闪现」
    setState("loading")
    void Promise.resolve()
      .then(() => load())
      .then(
        (next) => {
          if (!alive) return
          if (next === undefined) {
            setState("none")
            return
          }
          setData(next)
          setState("found")
        },
        // 取数失败独立 error，绝不伪装 none / loading。
        () => { if (alive) setState("error") },
      )
    return () => { alive = false }
  }, [resourceKey, load, epoch])

  const pageState = state === "found" ? "ready" : state
  const pageClass = [css.page, className ?? ""].filter((part) => part !== "").join(" ")

  let bodyNode: ReactNode
  if (state === "loading") bodyNode = <div className={css.stateSlot}>{loading}</div>
  else if (state === "none") bodyNode = <div className={css.stateSlot}>{none}</div>
  else if (state === "error") bodyNode = <div className={css.stateSlot}>{error?.(retry)}</div>
  else {
    const spec = data === undefined ? undefined : body?.({ data, refs })
    bodyNode = (
      <article
        ref={bodyRef}
        className={css.body}
        data-detail-unit="body"
        {...(bodyProps ?? {})}
      >
        {spec === undefined ? null : (
          <div className={css.bodyContent} {...(spec.attrs ?? {})}>{spec.content}</div>
        )}
      </article>
    )
  }

  return (
    <div ref={frameRef} className={css.frame} data-ui-template="detail-frame">
      {/* 顶栏通栏：跨满中栏，不受阅读列宽度影响。 */}
      <header className={css.topbar} data-detail-region="topbar">
        {topbar?.({ data })}
      </header>
      <section
        ref={pageRef}
        className={pageClass}
        data-ui-template="detail"
        data-state={pageState}
        data-detail-state={state}
        {...(containerProps ?? {})}
      >
        {data === undefined ? null : (
          <section className={css.titleRegion} data-detail-region="title">
            {title?.({ data, refs })}
          </section>
        )}
        {data === undefined ? null : (
          <section className={css.properties} data-detail-region="properties">
            {properties === undefined ? null : <DetailProperties {...properties({ data, refs })} />}
          </section>
        )}
        <section className={css.stateRegion} data-detail-region="state">
          {bodyNode}
        </section>
      </section>
    </div>
  )
}
