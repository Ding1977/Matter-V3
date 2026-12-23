/**
 * 列表页面模板（唯一一个）：页面头 + 工具位 + 行式列表 + 分组 + 多选 + 三态。
 *
 * ## 模板 / 变体边界
 *
 * - **模板元素**（本文件 + `list-template.module.css`）：页面头几何、行高与留白、
 *   行骨架（前导 / 标题 / 元信息 / 行尾操作）、hover / 选中 / 焦点、分组头、三态位置。
 * - **业务自有**（变体传入）：`leading` / `title` / `trailing` / `action` 的内容、
 *   工具条内容、分组规则、数据源。变体只填插槽，不复制模板样式。
 *
 * 改本文件 → 所有使用 `ListTemplate` 的业务页模板元素一起变。
 *
 * ## DOM 锚点（供门禁与真机核查，不是可视元素）
 *
 * `data-ui-template="header"`（页面头条）、`data-ui-template="state"`（三态容器）、
 * `data-ui-template="list"`（列表根）、`data-density`。表格形态与列表形态都带前两个，
 * 因此「页面级元素只在模板里渲染」是机器可判的形态。
 *
 * ## DOM 契约
 *
 * 业务方用 `containerProps` / `rowProps` / `groupProps` 透传既有 `data-*` 锚点；
 * 模板不硬编码某个业务的属性名。
 *
 * @module @matter/ui-matter/client/templates/list-template
 */

import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  TouchEvent as ReactTouchEvent,
} from "react"
import css from "./list-template.module.css"

/** 模板行（业务变体填插槽）。 */
export interface TemplateRow {
  /** 稳定 key（行的身份）。 */
  readonly key: string
  /** 行前导位（状态图标之外的图标 / 优先级）。 */
  readonly leading?: ReactNode
  /** 行标题（主角；变体负责空标题占位）。 */
  readonly title: ReactNode
  /** 行尾元信息（标签 / 负责人 / 时间等业务字段）。 */
  readonly trailing?: ReactNode
  /** 列模式下的单元格内容：key 对应模板的 `columns[].key`。 */
  readonly cells?: Readonly<Record<string, ReactNode>>
  /** 行尾操作（更多菜单等）。 */
  readonly action?: ReactNode
  /** 行内复选框（多选列表用；不传则不渲染）。 */
  readonly checkbox?: {
    readonly checked: boolean
    readonly label: string
    readonly onChange: (checked: boolean) => void
  }
  /** 行是否可点（`button` 语义给整行按钮，`none` 由行容器承载点击）。 */
  readonly hit?: "button" | "none"
  /** 行禁用态。 */
  readonly disabled?: boolean
  /** 行选中态。 */
  readonly selected?: boolean
  /** 透传给行容器的 `data-*`（业务契约锚点）。 */
  readonly rowProps?: Readonly<Record<string, string>>
  /** 行内联样式（仅几何覆盖，颜色/字号仍走模板）。 */
  readonly style?: CSSProperties
  /**
   * 行级交互（业务注入的行为；模板只挂到 `<li>` 上，不解释语义）。
   *
   * 有了它行才可聚焦，行菜单才可能只靠右键与键盘。触屏长按由业务在
   * `onTouchStart/onTouchEnd` 里自己做：浏览器不保证长按派发 `contextmenu`。
   */
  readonly interaction?: {
    readonly tabIndex?: number
    readonly onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void
    readonly onTouchStart?: (event: ReactTouchEvent<HTMLElement>) => void
    /** 手指在行上的移动：业务据此区分「长按」与「滑动列表」。 */
    readonly onTouchMove?: (event: ReactTouchEvent<HTMLElement>) => void
    readonly onTouchEnd?: (event: ReactTouchEvent<HTMLElement>) => void
    readonly onTouchCancel?: (event: ReactTouchEvent<HTMLElement>) => void
  }
}

/** 模板列（列模式下用于表头与行单元格的对齐）。 */
export interface TemplateColumn {
  /** 列身份，对应 `TemplateRow.cells` 的 key。 */
  readonly key: string
  /** 表头文字。 */
  readonly label: ReactNode
  /** 固定列宽（CSS 长度）；省略时列伸展占满剩余宽度。 */
  readonly width?: string
  /** 列内容对齐。 */
  readonly align?: "start" | "end"
  /** 附加在表头与行单元格上的类名，用于响应式隐藏等。 */
  readonly className?: string
  /** 当前排序列的方向；存在时表头显示箭头。 */
  readonly sorted?: "asc" | "desc"
}

/** 模板分组（可折叠；不传分组时渲染扁平列表）。 */
export interface TemplateGroup {
  /** 分组 key。 */
  readonly key: string
  /** 分组名（变体提供，模板不写业务文案）。 */
  readonly label?: ReactNode
  /** 分组图标（状态/优先级图标等，变体注入；模板只给 16px 图标槽）。 */
  readonly icon?: ReactNode
  /** 分组头状态色关闭（变体控制）：图标降为中性灰。 */
  readonly muted?: boolean
  /** 组内条数（胶囊展示）。 */
  readonly count?: number
  /** 分组是否折叠。 */
  readonly collapsed?: boolean
  /** 组头点击（折叠切换由变体持有状态）。 */
  readonly onToggle?: () => void
  /** 组头右侧新增动作（真实业务动作；标签用于无障碍与 tooltip）。 */
  readonly add?: { readonly label: string; readonly onClick: () => void }
  /** 组内行（与 `children` 二选一）。 */
  readonly rows: readonly TemplateRow[]
  /** 第二层子分组（与 `rows` 二选一）。 */
  readonly children?: readonly TemplateGroup[]
  /** 透传给分组容器的 `data-*`。 */
  readonly groupProps?: Readonly<Record<string, string>>
}

/** 全选栏（多选列表用）。 */
export interface TemplateSelect {
  /** 全选 / 半选 / 未选三态。 */
  readonly state: boolean | "mixed"
  readonly label: string
  readonly onChange: (checked: boolean) => void
}

/** 列表取数态（互斥；error 不伪装 empty）。 */
export type TemplateListState = "ready" | "loading" | "empty" | "error"

/**
 * 计数胶囊：页头条数与分组条数共用同一几何。
 * @param props - 计数值（数字或已格式化的节点）。
 * @returns 胶囊元素。
 */
export function TemplateCount(props: { readonly value: ReactNode }): ReactNode {
  return <span className={css.count}>{props.value}</span>
}

/**
 * 页面头条：一屏唯一标题 + 计数 + 工具位。列表与表格形态共用本件。
 * @param props - 标题 / 计数 / 工具位节点（工具条内容由业务注入）。
 * @returns 页头元素（三者皆无时返回 null，不占位）。
 */
export function TemplateHeader(props: {
  readonly title?: ReactNode
  readonly count?: number
  readonly toolbar?: ReactNode
}): ReactNode {
  const { title, count, toolbar } = props
  if (title === undefined && toolbar === undefined && count === undefined) return null
  return (
    <>
      {title === undefined && count === undefined ? null : (
        <header className={css.header} data-ui-template="header">
          {title === undefined ? null : <h1 className={css.pageTitle}>{title}</h1>}
          {count === undefined ? null : <TemplateCount value={count} />}
        </header>
      )}
      {toolbar === undefined ? null : <div className={css.toolbar}>{toolbar}</div>}
    </>
  )
}

/**
 * 三态容器：加载 / 空 / 错共用同一居中容器（业务只给内容节点）。
 * `state === "ready"` 时返回 null，正文由调用方渲染。
 * @param props - 取数态与三份内容节点。
 * @returns 状态容器元素或 null。
 */
export function TemplateStateSlot(props: {
  readonly state: TemplateListState
  readonly loading?: ReactNode
  readonly empty?: ReactNode
  readonly error?: ReactNode
}): ReactNode {
  const { state, loading, empty, error } = props
  if (state === "ready") return null
  const node = state === "loading" ? loading : state === "error" ? error : empty
  return <div className={css.state} data-ui-template="state">{node}</div>
}

/** 列表模板入参。 */
export interface ListTemplateProps {
  /** 页面标题（可选；不传则只渲染列表区）。 */
  readonly title?: ReactNode
  /** 标题后的计数。 */
  readonly count?: number
  /** 工具位（业务工具条原样注入，模板只给位置与间距）。 */
  readonly toolbar?: ReactNode
  /** 全选栏（可选）。 */
  readonly select?: TemplateSelect
  /** 已选条数文案（与 `select` 配套）。 */
  readonly selectedCountLabel?: ReactNode
  /** 分组列表（与 `rows` 二选一）。 */
  readonly groups?: readonly TemplateGroup[]
  /** 扁平行列表。 */
  readonly rows?: readonly TemplateRow[]
  /** 列模式：表头与每行单元格按同一列宽对齐。 */
  readonly columns?: readonly TemplateColumn[]
  /** 列模式首列（名称列）的表头文字。 */
  readonly nameLabel?: ReactNode
  /** 取数态：`ready` 渲染行；其余渲染对应节点。 */
  readonly state?: TemplateListState
  /** 加载态节点（业务给骨架，模板给位置）。 */
  readonly loading?: ReactNode
  /** 空态节点。 */
  readonly empty?: ReactNode
  /** 错误态节点。 */
  readonly error?: ReactNode
  /** 密度：`normal` 44px / `compact` 32px 行高。 */
  readonly density?: "normal" | "compact"
  /** 行点击。 */
  readonly onRowClick?: (key: string) => void
  /** 行右键（业务接自己的菜单）。 */
  readonly onRowContextMenu?: (key: string, point: { readonly x: number; readonly y: number }) => void
  /** 透传给列表容器的 `data-*`。 */
  readonly containerProps?: Readonly<Record<string, string>>
  /** owner 附加 className。 */
  readonly className?: string
}

/** 单元格内联几何：固定宽列与伸展列共用表头/行。 */
function columnStyle(column: TemplateColumn): CSSProperties {
  const width = column.width
  return {
    ...(width === undefined ? { flex: "1 1 0" } : { flex: `0 0 ${width}`, width }),
    ...(column.align === "end" ? { justifyContent: "flex-end", textAlign: "end" } : {}),
  }
}

/**
 * 渲染一行：行容器承载状态与 `data-*`，行内容按命中语义用 button 或 div。
 * @param props - 行规格、列定义与交互回调。
 * @returns 列表行元素。
 */
function Row(props: {
  readonly row: TemplateRow
  readonly density: "normal" | "compact"
  readonly columns?: readonly TemplateColumn[]
  readonly onRowClick?: (key: string) => void
  readonly onRowContextMenu?: (key: string, point: { readonly x: number; readonly y: number }) => void
}): ReactNode {
  const { row, density, columns, onRowClick, onRowContextMenu } = props
  const clickable = onRowClick !== undefined && row.disabled !== true
  const hit = row.hit ?? (clickable ? "button" : "none")
  const rowClass = [css.row, density === "compact" ? css.compact : ""]
    .filter((part) => part !== "")
    .join(" ")

  return (
    <li
      className={rowClass}
      data-selected={row.selected === true ? "true" : "false"}
      data-disabled={row.disabled === true ? "true" : "false"}
      tabIndex={row.interaction?.tabIndex}
      onKeyDown={row.interaction?.onKeyDown}
      onTouchStart={row.interaction?.onTouchStart}
      onTouchMove={row.interaction?.onTouchMove}
      onTouchEnd={row.interaction?.onTouchEnd}
      onTouchCancel={row.interaction?.onTouchCancel}
      style={row.style}
      onContextMenu={rowContextHandler(row, onRowContextMenu)}
      {...(row.rowProps ?? {})}
    >
      <RowCheckbox row={row} />
      <RowHit hit={hit} clickable={clickable} row={row} content={<RowContent row={row} columns={columns} />} onRowClick={onRowClick} />
    </li>
  )
}

/** 行右键处理器；未给回调时返回 `undefined`（不挂监听）。 */
function rowContextHandler(
  row: TemplateRow,
  onRowContextMenu?: (key: string, point: { readonly x: number; readonly y: number }) => void,
): ((event: ReactMouseEvent) => void) | undefined {
  if (onRowContextMenu === undefined) return undefined
  return (event) => {
    event.preventDefault()
    onRowContextMenu(row.key, { x: event.clientX, y: event.clientY })
  }
}

/** 行内容：前置 / 标题 / 后置 / 操作，未给的槽位不渲染；列模式按列槽位对齐。 */
function RowContent({ row, columns }: { readonly row: TemplateRow; readonly columns?: readonly TemplateColumn[] }): ReactNode {
  if (columns !== undefined) {
    return (
      <>
        <span className={css.nameCell}>
          {row.leading === undefined ? null : <span className={css.leading}>{row.leading}</span>}
          <span className={css.title}>{row.title}</span>
        </span>
        {columns.map((column) => (
          <span
            key={column.key}
            className={[css.cell, column.className ?? ""].filter((part) => part !== "").join(" ")}
            style={columnStyle(column)}
            data-column={column.key}
          >
            {row.cells?.[column.key] ?? null}
          </span>
        ))}
      </>
    )
  }
  return (
    <>
      {row.leading === undefined ? null : <span className={css.leading}>{row.leading}</span>}
      <span className={css.title}>{row.title}</span>
      {row.trailing === undefined ? null : <span className={css.trailing}>{row.trailing}</span>}
      {row.action === undefined ? null : <span className={css.action}>{row.action}</span>}
    </>
  )
}

/** 行前复选框；`row.checkbox` 未给时不渲染。 */
function RowCheckbox({ row }: { readonly row: TemplateRow }): ReactNode {
  if (row.checkbox === undefined) return null
  return (
    <input
      type="checkbox"
      className={css.checkbox}
      checked={row.checkbox.checked}
      aria-label={row.checkbox.label}
      disabled={row.disabled === true}
      onChange={(event) => row.checkbox?.onChange(event.currentTarget.checked)}
    />
  )
}

/** 行命中区：`button` 用原生按钮，否则用可聚焦 div（`clickable` 决定是否可交互）。 */
function RowHit(props: {
  readonly hit: "button" | "none"
  readonly clickable: boolean
  readonly row: TemplateRow
  readonly content: ReactNode
  readonly onRowClick?: (key: string) => void
}): ReactNode {
  const { hit, clickable, row, content, onRowClick } = props
  if (hit === "button") {
    return (
      <button
        type="button"
        className={css.hit}
        disabled={row.disabled === true}
        onClick={() => onRowClick?.(row.key)}
      >
        {content}
      </button>
    )
  }
  return (
    <div
      className={css.hit}
      role={clickable ? "link" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={clickable ? () => onRowClick?.(row.key) : undefined}
      onKeyDown={clickable ? (event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          onRowClick?.(row.key)
        }
      } : undefined}
    >
      {content}
    </div>
  )
}

/**
 * 分组头折叠箭头：展开向下，收起后旋转为向右（由 groupHead 的 aria-expanded 驱动）。
 * @returns 箭头元素。
 */
function GroupCaret(): ReactNode {
  return (
    <span className={css.groupCaret} aria-hidden="true">
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
        <path d="m2 3.5 3 3 3-3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

/**
 * 渲染分组：组头（折叠 + 名 + 条数 + 可选新增）+ 组内行或子分组。
 * @param props - 分组、列定义、密度与行回调。
 * @returns 分组元素。
 */
function Group(props: {
  readonly group: TemplateGroup
  readonly density: "normal" | "compact"
  readonly columns?: readonly TemplateColumn[]
  readonly onRowClick?: (key: string) => void
  readonly onRowContextMenu?: (key: string, point: { readonly x: number; readonly y: number }) => void
}): ReactNode {
  const { group, density, columns, onRowClick, onRowContextMenu } = props
  const hasHeader = group.label !== undefined || group.add !== undefined
  return (
    <div className={css.group} {...(group.groupProps ?? {})}>
      {hasHeader
        ? (
          <div className={css.groupHeadRow}>
            {group.label === undefined
              ? <span className={css.groupHeadSpacer} />
              : (
                <button
                  type="button"
                  className={css.groupHead}
                  data-muted={group.muted === true ? "true" : "false"}
                  aria-expanded={group.collapsed !== true}
                  onClick={group.onToggle}
                >
                  <GroupCaret />
                  {group.icon === undefined ? null : <span className={css.groupIcon} aria-hidden="true">{group.icon}</span>}
                  <span className={css.groupLabel}>{group.label}</span>
                  {group.count === undefined ? null : <TemplateCount value={group.count} />}
                </button>
              )}
            {group.add === undefined
              ? null
              : (
                <button
                  type="button"
                  className={css.groupAdd}
                  aria-label={group.add.label}
                  title={group.add.label}
                  onClick={group.add.onClick}
                >
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path d="M7 2.5v9M2.5 7h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>
                </button>
              )}
          </div>
        )
        : null}
      {group.collapsed === true
        ? null
        : group.children !== undefined && group.children.length > 0
          ? (
            <div className={css.subgroups}>
              {group.children.map((child) => (
                <Group key={child.key} group={child} density={density} columns={columns}
                  onRowClick={onRowClick} onRowContextMenu={onRowContextMenu} />
              ))}
            </div>
          )
          : group.rows.map((row) => (
            <Row key={row.key} row={row} density={density} columns={columns} onRowClick={onRowClick} onRowContextMenu={onRowContextMenu} />
          ))}
    </div>
  )
}

/**
 * 列表页面模板：业务页只需填标题、工具条和行插槽。
 * @param props - 页面头、工具位、行/分组、列定义、三态与交互。
 * @returns 列表页面元素。
 */
export function ListTemplate(props: ListTemplateProps): ReactNode {
  const {
    title, count, toolbar, select, selectedCountLabel, groups, rows, columns, nameLabel,
    state = "ready", loading, empty, error, density = "normal",
    onRowClick, onRowContextMenu, containerProps, className,
  } = props
  const rootClass = [css.root, className ?? ""].filter((part) => part !== "").join(" ")

  let body: ReactNode
  if (state !== "ready") {
    body = <TemplateStateSlot state={state} loading={loading} empty={empty} error={error} />
  } else {
    body = (
      <div className={css.list} {...(select === undefined ? {} : { "data-ui-template-select": "true" })}>
        {select === undefined ? null : (
          <div className={css.selectBar}>
            <label className={css.selectLabel}>
              <input
                type="checkbox"
                checked={select.state === true}
                ref={(el) => { if (el !== null) el.indeterminate = select.state === "mixed" }}
                aria-checked={select.state === "mixed" ? "mixed" : select.state}
                aria-label={select.label}
                onChange={(event) => select.onChange(event.currentTarget.checked)}
              />
              <span>{select.label}</span>
            </label>
            {selectedCountLabel === undefined ? null : <span className={css.selectedCount}>{selectedCountLabel}</span>}
          </div>
        )}
        {columns === undefined
          ? null
          : (
            <div className={css.columnsHeader} data-ui-template="columns">
              <span className={`${css.nameCell} ${css.headerNameCell}`}>{nameLabel}</span>
              {columns.map((column) => (
                <span
                  key={column.key}
                  className={[css.headerCell, column.className ?? ""].filter((part) => part !== "").join(" ")}
                  style={columnStyle(column)}
                  data-column={column.key}
                >
                  {column.label}
                  {column.sorted === undefined
                    ? null
                    : <span className={css.sortArrow} aria-hidden="true">{column.sorted === "desc" ? "↓" : "↑"}</span>}
                </span>
              ))}
            </div>
          )}
        <ul className={css.rows}>
          {groups !== undefined && groups.length > 0
            ? groups.map((group) => (
              <Group key={group.key} group={group} density={density} columns={columns}
                onRowClick={onRowClick} onRowContextMenu={onRowContextMenu} />
            ))
            : (rows ?? []).map((row) => (
              <Row key={row.key} row={row} density={density} columns={columns}
                onRowClick={onRowClick} onRowContextMenu={onRowContextMenu} />
            ))}
        </ul>
      </div>
    )
  }

  return (
    <section className={rootClass} data-ui-template="list" data-density={density} {...(containerProps ?? {})}>
      <TemplateHeader title={title} count={count} toolbar={toolbar} />
      {body}
    </section>
  )
}