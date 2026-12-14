/**
 * React section for Settings → Models. It is intentionally DOM-free of host
 * services: all data and writes arrive through {@link ModelsSectionSource}.
 *
 * @module @matter/ui-llm/client/apply/ModelsSection
 */

import {
  createElement as h,
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
  type ComponentType,
  type ReactNode,
} from "react"
import type { ModelCard, ProviderCard } from "@matter/llm-controller"
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  PolarAngleAxis,
  RadialBar,
  RadialBarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import HeatMapModule from "@uiw/react-heat-map"
import { ChevronIcon, RefreshIcon } from "./icons.ts"
import type { AdminProviderUsage } from "@matter/llm-controller/types"
import type { ModelsSectionData, ModelsSectionProps, ModelsSectionSource } from "../contract/index.ts"
import {
  balanceView,
  enablePatch,
  initialPageState,
  priceText,
  usageOf,
  modelEnabled,
  priceTagsOf,
  providerOf,
  selectTab,
  setQuery,
  toggleProvider,
  visibleModels,
  type ModelsPageState,
  type ModelsTab,
} from "../domain/index.ts"

/** Section-local CSS: theme-neutral, using the app design tokens. */
const css = `
.dsh-models{display:flex;flex-direction:column;gap:16px;color:inherit;font-family:var(--dsw-font-family);font-size:var(--dsw-font-s-14-font-size);line-height:var(--dsw-font-s-14-line-height)}
.dsh-models *{box-sizing:border-box}
.dsh-head{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap}
.dsh-eyebrow{font:var(--dsw-font-xxs-strong-12);letter-spacing:.04em;text-transform:uppercase;opacity:.65}
.dsh-title{margin:0;font:var(--dsw-font-xl-24)}
.dsh-actions{display:flex;gap:8px;flex-wrap:wrap}
.dsh-providers{display:flex;flex-direction:column;gap:12px}
.dsh-provider,.dsh-panel{border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill)}
.dsh-provider{overflow:hidden}
.dsh-provider-head{display:flex;align-items:center;gap:10px;padding:12px 14px}
.dsh-provider-toggle{display:flex;align-items:center;gap:10px;flex:1;min-width:0;padding:0;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer}
.dsh-provider-body{padding:0 14px 14px}
.dsh-chevron{flex:none;opacity:.6;transition:transform .15s}
.dsh-chevron-open{transform:rotate(180deg)}
.dsh-input{width:100%;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit}
.dsh-provider-active{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 6%,var(--dsw-alias-settings-card-fill))}
.dsh-provider-toggle strong{font:var(--dsw-font-s-strong-14);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-muted{opacity:.65;margin:0}
.dsh-tabs{display:flex;gap:4px;border-bottom:1px solid color-mix(in srgb,currentColor 16%,transparent);margin:0 0 16px;overflow-x:auto}
.dsh-tab{border:0;background:transparent;padding:9px 12px;color:inherit;opacity:.65;border-bottom:2px solid transparent;cursor:pointer;white-space:nowrap;font:var(--dsw-font-s-14)}
.dsh-tab-active{border:0;background:transparent;padding:9px 12px;color:inherit;border-bottom:2px solid var(--dsw-alias-state-business-primary);cursor:pointer;white-space:nowrap;font:var(--dsw-font-s-strong-14)}
.dsh-tab:focus-visible,.dsh-btn:focus-visible,.dsh-provider-toggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dsh-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:8px 0 12px;flex-wrap:wrap}
.dsh-table-wrap{overflow-x:auto}
.dsh-table{width:100%;border-collapse:collapse;table-layout:fixed}
.dsh-th{text-align:left;padding:10px 8px;border-bottom:1px solid color-mix(in srgb,currentColor 16%,transparent);font:var(--dsw-font-xxs-strong-12);white-space:nowrap;opacity:.65}
.dsh-td{text-align:left;padding:10px 8px;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent);vertical-align:top}
.dsh-model-line{display:flex;align-items:center;gap:6px;min-width:0}
.dsh-model-name{font:var(--dsw-font-s-strong-14);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;min-width:0}
.dsh-model-id{font:var(--dsw-font-xxs-12);font-family:var(--ds-font-family-code);opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-badge{display:inline-block;border-radius:999px;corner-shape:round;padding:1px 7px;font:var(--dsw-font-xxxs-strong-11);background:color-mix(in srgb,currentColor 12%,transparent)}
.dsh-badge-success{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent)}
.dsh-badge-info{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent)}
.dsh-badge-warning{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent)}
.dsh-badge-neutral{background:color-mix(in srgb,currentColor 10%,transparent);opacity:.75}
.dsh-btn{border-radius:var(--dsw-radius-sm);padding:6px 10px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);background:transparent;color:inherit;cursor:pointer;font:var(--dsw-font-xs-strong-13)}
.dsh-btn:hover{background:color-mix(in srgb,currentColor 7%,transparent)}
.dsh-btn:disabled{opacity:.4;cursor:default}
.dsh-btn-primary{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.dsh-btn-primary:hover{border-color:var(--dsw-alias-button-primary-hover);background:var(--dsw-alias-button-primary-hover)}
.dsh-kv{display:flex;flex-direction:column}
.dsh-kv-row{display:flex;justify-content:space-between;align-items:baseline;gap:16px;padding:10px 0;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent)}
.dsh-kv-row span{opacity:.65}
.dsh-kv-row strong{font:var(--dsw-font-s-strong-14);text-align:right}
.dsh-rings{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:4px}
.dsh-ring{display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0}
.dsh-ring-chart{position:relative;width:100%}
.dsh-ring-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none}
.dsh-ring-center strong{font:var(--dsw-font-l-20)}
.dsh-ring-center small{font:var(--dsw-font-xxs-12);opacity:.65}
.dsh-ring small{max-width:100%;text-align:center;overflow-wrap:anywhere}
.dsh-range{display:flex;gap:2px;margin-bottom:8px}
.dsh-range-btn,.dsh-range-active{padding:4px 10px;border-radius:var(--dsw-radius-xs);border:1px solid transparent;background:transparent;color:inherit;cursor:pointer;font:var(--dsw-font-xxs-strong-12);opacity:.65}
.dsh-range-active{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,transparent);opacity:1}
.dsh-chart-wrap{width:100%}
.dsh-models .recharts-bar-rectangle path{fill:var(--dsw-alias-chart-messages)}
.dsh-models .recharts-radial-bar-sector{fill:var(--dsw-alias-chart-messages)}
.dsh-models .recharts-line-curve{stroke:var(--dsw-alias-chart-messages)}
.dsh-heatmap{width:100%;overflow-x:auto;margin-top:8px;padding-bottom:4px}
.dsh-heatmap svg.w-heatmap{display:block;min-width:100%}
.dsh-heatmap svg.w-heatmap rect{fill:var(--dsw-alias-chart-messages)}
.dsh-heatmap svg.w-heatmap rect:hover{stroke:color-mix(in srgb,currentColor 45%,transparent);stroke-width:1px}
.dsh-heat-legend{display:flex;align-items:center;justify-content:flex-end;gap:4px;margin-top:6px;font:var(--dsw-font-xxs-12);opacity:.7}
.dsh-heat-legend i{display:inline-block;width:10px;height:10px;border-radius:2px}
.dsh-section-title{margin:20px 0 6px;font:var(--dsw-font-xs-strong-13);opacity:.65}
.dsh-panel{padding:14px;margin-bottom:12px;min-width:0}
.dsh-panel-title{margin:0 0 8px;font:var(--dsw-font-xs-strong-13);opacity:.65}
.dsh-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;cursor:pointer}
.dsh-icon-btn:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
.dsh-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dsh-icon-btn:disabled{opacity:.4;cursor:default}
.dsh-switch{position:relative;display:inline-flex;width:36px;height:20px;flex:none;vertical-align:middle}
.dsh-switch input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;z-index:1}
.dsh-switch span{position:absolute;inset:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);transition:background .12s}
.dsh-switch span::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-switch-thumb);transition:transform .12s}
.dsh-switch input:checked + span::after{background:var(--dsw-alias-label-primary-foreground)}
.dsh-switch input:checked + span{background:var(--dsw-alias-brand-primary)}
.dsh-switch input:checked + span::after{transform:translateX(16px)}
.dsh-switch input:focus-visible + span{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dsh-switch input:disabled + span{opacity:.5}
.dsh-switch input:disabled{cursor:default}
.dsh-td-toggle{width:72px;text-align:right}
.dsh-col-model{width:45%}
.dsh-td-price{white-space:normal}
.dsh-price-line{white-space:nowrap}
.dsh-tags{display:flex;grid-column:1/-1;gap:6px;flex-wrap:wrap}
.dsh-tags-line{flex-wrap:nowrap;overflow:hidden;margin-top:4px}
.dsh-tag{display:inline-block;padding:1px 8px;border-radius:999px;corner-shape:round;font:var(--dsw-font-xxs-12);white-space:nowrap;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent)}
.dsh-tag-info{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent)}
.dsh-tag-success{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent)}
.dsh-tag-warning{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent)}
.dsh-tag-neutral{background:color-mix(in srgb,currentColor 10%,transparent);opacity:.75}
`

/** One labeled card. */
function card(title: string, ...children: ReactNode[]): ReactNode {
  return h("article", { className: "dsh-panel", key: title },
    h("h3", { className: "dsh-panel-title" }, title),
    ...children,
  )
}

/** Tone class for a model badge; literals keep the stylesheet contract exact. */
function badgeClass(tone: "neutral" | "info" | "success" | "warning"): string {
  if (tone === "success") return "dsh-badge-success"
  if (tone === "warning") return "dsh-badge-warning"
  if (tone === "neutral") return "dsh-badge-neutral"
  return "dsh-badge-info"
}

/** Tone class for a price tag; literals keep the stylesheet contract exact. */
function tagClass(tone: "neutral" | "info" | "success" | "warning"): string {
  if (tone === "success") return "dsh-tag-success"
  if (tone === "warning") return "dsh-tag-warning"
  if (tone === "neutral") return "dsh-tag-neutral"
  return "dsh-tag-info"
}

/** Localized window label. */
function windowLabel(windowId: string | undefined, t: ModelsSectionProps["t"]): string {
  if (windowId === "5h") return t("window5h")
  if (windowId === "week") return t("windowWeek")
  if (windowId === "month") return t("windowMonth")
  return windowId ?? t("usage")
}

/** Theme-aware Recharts tooltip chrome. */
const TOOLTIP_STYLE = {
  background: "var(--dsw-alias-tooltip-bg)",
  border: "1px solid var(--dsw-alias-border-l3)",
  borderRadius: 8,
  boxShadow: "var(--dsw-elevation-panel)",
  color: "var(--dsw-alias-tooltip-label)",
  fontSize: 12,
  padding: "8px 10px",
} as const

/** One heatmap value. */
interface HeatMapValue {
  readonly date: string
  readonly count: number
  readonly content?: string
}

/** Heatmap props this section passes. */
interface HeatMapProps {
  readonly value: readonly HeatMapValue[]
  readonly startDate?: Date
  readonly endDate?: Date
  readonly rectSize?: number
  readonly space?: number
  readonly rectProps?: Record<string, unknown>
  readonly panelColors?: Readonly<Record<number, string>>
  readonly weekLabels?: readonly string[]
  readonly style?: Record<string, string | number>
  readonly width?: string | number
  readonly legendCellSize?: number
  readonly monthLabels?: readonly string[]
  readonly rectRender?: (props: Record<string, unknown>, item: HeatMapValue) => ReactNode
}

/** Heatmap component typed with the props this section passes. */
const HeatMapChart = HeatMapModule as unknown as ComponentType<HeatMapProps>

/** Recharts container typed with the props this section passes. */
const ChartContainer = ResponsiveContainer as unknown as ComponentType<{
  readonly width?: number | string
  readonly height?: number | string
  readonly children?: ReactNode
}>

/** One aggregated usage bucket for the bar chart. */
interface UsageBucket {
  readonly label: string
  readonly cost: number
  readonly tokens: number
  readonly requests: number
}

/** One daily usage row as the section renders it. */
type UsageRow = AdminProviderUsage["days"][number]

/** Format one cost in its own currency. */
function costText(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("zh-CN", { style: "currency", currency }).format(amount)
  } catch {
    return `${currency} ${amount.toFixed(2)}`
  }
}

/** Usage range for the bar chart. */
type UsageRange = "day" | "week" | "month"

/** Aggregate upstream daily rows into day, week, or month buckets. */
function usageBuckets(days: readonly UsageRow[], range: UsageRange): readonly UsageBucket[] {
  const rows = [...days].sort((left, right) => left.date.localeCompare(right.date))
  const buckets = new Map<string, UsageBucket>()
  for (const row of rows) {
    const date = new Date(`${row.date}T00:00:00`)
    let key: string
    let label: string
    if (range === "day") {
      key = row.date
      label = row.date.slice(5)
    } else if (range === "week") {
      const monday = new Date(date)
      monday.setDate(date.getDate() - ((date.getDay() + 6) % 7))
      key = monday.toISOString().slice(0, 10)
      label = key.slice(5)
    } else {
      key = row.date.slice(0, 7)
      label = key
    }
    const current = buckets.get(key) ?? { label, cost: 0, tokens: 0, requests: 0 }
    buckets.set(key, {
      label,
      cost: current.cost + row.cost,
      tokens: current.tokens + row.tokens,
      requests: current.requests + row.requests,
    })
  }
  const limit = range === "day" ? 14 : range === "week" ? 8 : 6
  return [...buckets.values()].slice(-limit)
}

/** Remaining quota rings for the upstream windows. */
function quotaRings(provider: ProviderCard, t: ModelsSectionProps["t"]): ReactNode {
  if (provider.balances.length === 0) return h("p", { className: "dsh-muted" }, t("noData"))
  return h("div", { className: "dsh-rings" }, ...provider.balances.map((balance) => {
    const view = balanceView(balance)
    const remaining = view.percent
    const reset = balance.resetAt === undefined
      ? undefined
      : new Date(balance.resetAt).toLocaleString(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    return h("div", { key: `${balance.windowId ?? balance.scope}-${balance.unit}`, className: "dsh-ring" },
      h("div", { className: "dsh-ring-chart", style: { minHeight: 112 } },
        remaining === undefined
          ? null
          : h(ChartContainer, { width: "100%", height: 112 },
            h(RadialBarChart, {
              innerRadius: "76%",
              outerRadius: "100%",
              data: [{ value: remaining }],
              startAngle: 90,
              endAngle: -270,
            },
            h(PolarAngleAxis, { type: "number", domain: [0, 100], tick: false }),
            h(RadialBar, { dataKey: "value", background: { fill: "currentColor", fillOpacity: 0.12 }, cornerRadius: 8 }),
            ),
          ),
        h("div", { className: "dsh-ring-center" },
          h("strong", {}, view.text),
          h("small", {}, windowLabel(balance.windowId, t)),
        ),
      ),
      h("small", { className: "dsh-muted" }, balance.stale ? t("stale") : remaining === 100 ? t("unused") : reset === undefined ? t("noData") : t("resetAt", { time: reset })),
    )
  }))
}

/** Daily usage bar chart with period switching. */
function usageBars(days: readonly UsageRow[], currency: string, range: UsageRange, onRange: (range: UsageRange) => void, t: ModelsSectionProps["t"]): ReactNode {
  const data = usageBuckets(days, range)
  if (data.length === 0) return h("p", { className: "dsh-muted" }, t("noData"))
  return h("div", {},
    h("div", { className: "dsh-range" },
      ...(["day", "week", "month"] as const).map((value) => h("button", {
        key: value,
        type: "button",
        className: value === range ? "dsh-range-active" : "dsh-range-btn",
        onClick: () => onRange(value),
      }, value === "day" ? t("rangeDay") : value === "week" ? t("rangeWeek") : t("rangeMonth"))),
    ),
    h("div", { className: "dsh-chart-wrap" },
      h(ChartContainer, { width: "100%", height: 220 },
        h(BarChart, { data, margin: { top: 8, right: 8, left: 0, bottom: 0 } },
          h(CartesianGrid, { strokeDasharray: "3 3", vertical: false, stroke: "color-mix(in srgb, currentColor 14%, transparent)", strokeWidth: 1 }),
          h(XAxis, { dataKey: "label", tick: { fontSize: 11 }, axisLine: false, tickLine: false }),
          h(YAxis, { hide: true }),
          h(Tooltip, {
            contentStyle: TOOLTIP_STYLE,
            itemStyle: { color: "inherit" },
            labelStyle: { color: "inherit", opacity: 0.75, marginBottom: 4 },
            cursor: { fill: "currentColor", fillOpacity: 0.06 },
            formatter: (value: unknown) => [costText(Number(value), currency), t("cost")],
            labelFormatter: (_label: unknown, payload: readonly { readonly payload?: UsageBucket }[]) => {
              const bucket = payload[0]?.payload
              return bucket === undefined ? "" : `${bucket.label} · ${bucket.tokens.toLocaleString()} tokens · ${String(bucket.requests)} ${t("requests")}`
            },
          } as never),
          h(Bar, { dataKey: "cost", radius: [6, 6, 0, 0], maxBarSize: 40 }),
        ),
      ),
    ),
  )
}

/** Upstream daily usage calendar heatmap. */
function UsageHeatmap(props: {
  readonly days: readonly UsageRow[]
  readonly t: ModelsSectionProps["t"]
}): ReactNode {
  const { days, t } = props
  const [ready, setReady] = useState(false)
  useEffect(() => { setReady(true) }, [])
  if (!ready) return null
  if (days.length === 0) return h("p", { className: "dsh-muted" }, t("noData"))
  const values = days.map((row) => ({
    date: row.date.replace(/-/g, "/"),
    count: row.cost,
    content: `${row.date} · ${costText(row.cost, row.currency)} · ${row.tokens.toLocaleString()} tokens`,
  }))
  const max = Math.max(1, ...values.map((row) => row.count))
  const end = new Date()
  const start = new Date(end)
  start.setDate(start.getDate() - 230)
  const level = (count: number | undefined): number => {
    if (count === undefined || !(count > 0)) return 0.1
    const ratio = count / max
    if (ratio < 0.2) return 0.28
    if (ratio < 0.4) return 0.45
    if (ratio < 0.6) return 0.62
    if (ratio < 0.8) return 0.82
    return 1
  }
  return h("div", {},
    h("div", { className: "dsh-heatmap" },
      h(HeatMapChart, {
        value: values,
        startDate: start,
        endDate: end,
        rectSize: 12,
        space: 3,
        rectProps: { rx: 2 },
        weekLabels: ["日", "一", "二", "三", "四", "五", "六"],
        monthLabels: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
        legendCellSize: 0,
        width: "100%",
        style: { width: "100%", color: "inherit" },
        rectRender: (props, item) => h("rect", {
          ...props,
          rx: 2,
          fillOpacity: level(item.count),
        }, h("title", {}, item.content ?? "")),
      }),
    ),
    h("div", { className: "dsh-heat-legend" },
      h("span", {}, t("less")),
      ...[0.1, 0.28, 0.45, 0.62, 0.82, 1].map((opacity) => h("i", {
        key: opacity,
        style: { background: "var(--dsw-alias-chart-messages)", opacity },
      })),
      h("span", {}, t("more")),
    ),
  )
}

/** Locally sampled window-usage line; the series is the global maximum. */
function LocalUsageChart(props: {
  readonly history: readonly { readonly at: string; readonly used: number }[]
  readonly t: ModelsSectionProps["t"]
}): ReactNode {
  const { history, t } = props
  if (history.length === 0) return h("p", { className: "dsh-muted" }, t("noSamples"))
  const data = history.map((sample) => ({
    at: new Date(sample.at).toLocaleString(),
    used: Math.round(sample.used),
  }))
  return h("div", {},
    h("p", { className: "dsh-muted" }, t("sampledHint")),
    h(ChartContainer, { width: "100%", height: 160 },
      h(LineChart, { data, margin: { top: 8, right: 8, left: 0, bottom: 0 } },
        h(XAxis, { dataKey: "at", hide: true }),
        h(YAxis, { domain: [0, 100], width: 30, tick: { fontSize: 10 }, axisLine: false, tickLine: false }),
        h(Tooltip, {
          contentStyle: TOOLTIP_STYLE,
          itemStyle: { color: "inherit" },
          labelStyle: { color: "inherit", opacity: 0.75, marginBottom: 4 },
          formatter: (value: unknown) => [`${String(value)}%`, t("usage")],
        } as never),
        h(Line, { type: "monotone", dataKey: "used", dot: false, strokeWidth: 2 }),
      ),
    ),
  )
}

/** Model table for one provider. */
function modelTable(
  models: readonly ModelCard[],
  provider: string,
  providerEnabled: boolean,
  actions: ModelsSectionProps["source"]["actions"],
  run: (action: (() => Promise<void>) | undefined) => void,
  t: ModelsSectionProps["t"],
): ReactNode {
  return h("div", { className: "dsh-table-wrap" },
    h("table", { className: "dsh-table" },
      h("thead", {}, h("tr", {},
        h("th", { className: "dsh-th dsh-col-model" }, t("model")),
        h("th", { className: "dsh-th" }, t("priceActivity")),
        h("th", { className: "dsh-th dsh-td-toggle" }, t("enable")),
      )),
      h("tbody", {}, ...models.map((model) => {
        const enabled = modelEnabled(model)
        const otherEnabled = models.some((candidate) => candidate.model !== model.model && modelEnabled(candidate))
        const cost = model.quote === undefined
          ? model.referenceCost
          : { input: model.quote.rates.input, output: model.quote.rates.output, currency: model.quote.currency }
        const tags = priceTagsOf(model, t)
        return h("tr", { key: model.model },
          h("td", { className: "dsh-td dsh-col-model" },
            h("div", { className: "dsh-model-line" },
              h("span", { className: "dsh-model-name" }, model.displayName),
              model.badge === undefined
                ? null
                : h("span", { className: `dsh-badge ${badgeClass(model.badge.tone)}`, title: model.badge.text }, model.badge.text),
            ),
            h("div", { className: "dsh-model-id" }, model.model),
          ),
          h("td", { className: "dsh-td dsh-td-price" },
            h("div", { className: "dsh-price-line" },
              priceText(cost, t("notConfigured")),
            ),
            tags.length === 0
              ? h("div", { className: "dsh-tags dsh-tags-line" }, h("span", { className: "dsh-muted" }, "—"))
              : h("div", { className: "dsh-tags dsh-tags-line", title: tags.map((tag) => tag.text).join(" · ") },
                ...tags.map((tag) => h("span", {
                  key: tag.text,
                  className: ["dsh-tag", tagClass(tag.tone)].join(" "),
                  title: tag.text,
                }, tag.text)),
              ),
          ),
          h("td", { className: "dsh-td dsh-td-toggle" },
            h("label", { className: "dsh-switch" },
              h("input", {
                type: "checkbox",
                role: "switch",
                checked: enabled,
                disabled: actions === undefined,
                "aria-label": `${t("enable")} ${model.displayName}`,
                onChange: (event: ChangeEvent<HTMLInputElement>) => {
                  const next = event.target.checked
                  run(actions === undefined ? undefined : async () => {
                    await actions.patchOverlay(provider, model.model, enablePatch(next))
                    if (next && !providerEnabled) await actions.setProviderEnabled(provider, true)
                    else if (!next && !otherEnabled) await actions.setProviderEnabled(provider, false)
                  })
                },
              }),
              h("span", {}),
            ),
          ),
        )
      })),
    ),
  )
}

/**
 * Last snapshot each source rendered, so reopening the section paints the
 * previous data immediately and refreshes in the background.
 */
const snapshots = new WeakMap<ModelsSectionSource, ModelsSectionData>()

/** Cached snapshot for one source, when this session already loaded it. */
function lastSnapshotOf(source: ModelsSectionSource): ModelsSectionData | null {
  return snapshots.get(source) ?? null
}

/** Settings → Models section. */
export function ModelsSection(props: ModelsSectionProps): ReactNode {
  const { source, t, initialProvider } = props
  const [data, setData] = useState<ModelsSectionData | null>(() => lastSnapshotOf(source))
  const [page, setPage] = useState<ModelsPageState>(initialPageState(initialProvider))
  const [providerQuery, setProviderQuery] = useState("")
  const [range, setRange] = useState<UsageRange>("day")
  const [error, setError] = useState<string | undefined>()

  const load = useCallback((): void => {
    void source.load()
      .then((next) => {
        snapshots.set(source, next)
        setData(next)
        setError(undefined)
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason))
      })
  }, [source])

  useEffect(() => { load() }, [load])

  const run = useCallback((action: (() => Promise<void>) | undefined): void => {
    if (action === undefined) return
    void action().then(load).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [load])

  if (error !== undefined) {
    return h("div", { className: "dsh-models" },
      h("style", { key: "css" }, css),
      card(t("error"), h("p", { className: "dsh-muted" }, error), h("button", { className: "dsh-btn", onClick: load }, t("retry"))),
    )
  }
  if (data === null) return h("p", { className: "dsh-muted" }, t("loading"))
  if (data.providers.length === 0) return h("p", { className: "dsh-muted" }, t("emptyProviders"))

  const active = providerOf(data, page.selectedProvider) ?? data.providers[0]
  if (active === undefined) return h("p", { className: "dsh-muted" }, t("emptyProviders"))
  const models = visibleModels(data, active.provider, page.query)
  const actions = source.actions
  const providers = data.providers.filter((provider) => {
    const query = providerQuery.trim().toLowerCase()
    return query.length === 0 || provider.displayName.toLowerCase().includes(query) || provider.provider.toLowerCase().includes(query)
  })
  const tabs: readonly ModelsTab[] = ["models", "account"]

  let content: ReactNode = null
  if (page.tab === "models") {
    content = h("div", {},
      h("input", { className: "dsh-input", placeholder: t("searchModel"), value: page.query, onChange: (event: ChangeEvent<HTMLInputElement>) => setPage(setQuery(page, event.target.value)) }),
      h("div", { className: "dsh-toolbar" },
        h("button", {
          className: "dsh-icon-btn",
          type: "button",
          title: t("sync"),
          "aria-label": t("sync"),
          disabled: actions === undefined,
          onClick: () => run(actions === undefined ? undefined : async () => {
            if (actions.refreshCatalog !== undefined) await actions.refreshCatalog(active.provider)
            else await actions.applyServing(active.provider)
          }),
        }, h(RefreshIcon, {})),
        h("span", { className: "dsh-muted" }, `${String(models.length)} ${t("modelsCount")} · ${String(models.filter((model) => model.selectable).length)} ${t("selectedCount")}`),
      ),
      modelTable(models, active.provider, active.enabled, actions, run, t),
    )
  } else if (page.tab === "account") {
    const usage = usageOf(data, active.provider)
    const usageDays = usage?.days ?? []
    const usageSource = usage?.source ?? "ledger"
    content = h("div", {},
      h("div", { className: "dsh-kv" },
        h("div", { className: "dsh-kv-row" }, h("span", {}, t("billing")), h("strong", {}, active.billingMode ?? t("notConfigured"))),
        h("div", { className: "dsh-kv-row" }, h("span", {}, t("plan")), h("strong", {}, active.planId ?? t("notConfigured"))),
      ),
      h("h3", { className: "dsh-section-title" }, t("quota")),
      quotaRings(active, t),
      usageDays.length === 0
        ? h("p", { className: "dsh-muted" }, t("noData"))
        : h("div", {},
          h("h3", { className: "dsh-section-title" }, t("usageChart")),
          h("p", { className: "dsh-muted" }, usageSource === "ledger" ? t("usageLedger") : t("usageUpstream")),
          usageBars(usageDays, usageDays.at(-1)?.currency ?? "CNY", range, setRange, t),
          h("h3", { className: "dsh-section-title" }, t("usageHeatmap")),
          h(UsageHeatmap, { days: usageDays, t }),
        ),
      h("h3", { className: "dsh-section-title" }, t("localSamples")),
      h(LocalUsageChart, { history: data.usageHistory ?? [], t }),
    )
  }

  return h("main", { className: "dsh-models" },
    h("style", { key: "css" }, css),
    h("header", { className: "dsh-head" },
      h("div", {},
        h("div", { className: "dsh-eyebrow" }, t("eyebrow")),
        h("h1", { className: "dsh-title" }, t("title")),
      ),
      h("div", { className: "dsh-actions" },
        h("button", { className: "dsh-btn", disabled: actions === undefined, onClick: () => run(actions === undefined ? undefined : () => actions.refreshBalances()) }, t("refreshBalances")),
        h("button", { className: "dsh-btn dsh-btn-primary", disabled: true, title: t("addProvider") }, t("addProvider")),
      ),
    ),
    h("input", { className: "dsh-input", placeholder: t("searchProvider"), value: providerQuery, onChange: (event: ChangeEvent<HTMLInputElement>) => setProviderQuery(event.target.value) }),
    h("div", { className: "dsh-providers" }, ...providers.map((provider) => {
      const expanded = page.selectedProvider === provider.provider
      const providerModels = data.models.filter((model) => model.provider === provider.provider)
      const providerOn = provider.enabled && providerModels.some((model) => modelEnabled(model))
      return h("section", {
        key: provider.provider,
        className: expanded ? "dsh-provider dsh-provider-active" : "dsh-provider",
      },
      h("div", { className: "dsh-provider-head" },
        h("button", {
          className: "dsh-provider-toggle",
          type: "button",
          "aria-expanded": expanded,
          onClick: () => setPage(toggleProvider(page, provider.provider)),
        },
        h("span", { className: expanded ? "dsh-chevron dsh-chevron-open" : "dsh-chevron" }, h(ChevronIcon, {})),
        h("strong", {}, provider.displayName),
        provider.enabled ? null : h("span", { className: "dsh-badge" }, t("disabled")),
        ),
        h("label", {
          className: "dsh-switch",
          title: providerOn ? t("disable") : t("enable"),
          onClick: (event) => { event.stopPropagation() },
        },
        h("input", {
          type: "checkbox",
          role: "switch",
          checked: providerOn,
          disabled: actions === undefined,
          "aria-label": `${providerOn ? t("disable") : t("enable")} ${provider.displayName}`,
          onChange: (event: ChangeEvent<HTMLInputElement>) => {
            const next = event.target.checked
            run(actions === undefined ? undefined : async () => {
              if (actions.setModelsEnabled !== undefined) {
                await actions.setModelsEnabled(provider.provider, next)
                return
              }
              const rows = data.models.filter((model) => model.provider === provider.provider)
              if (next) {
                await actions.setProviderEnabled(provider.provider, true)
                await Promise.all(rows.map((model) => actions.patchOverlay(provider.provider, model.model, enablePatch(true))))
              } else {
                await Promise.all(rows.map((model) => actions.patchOverlay(provider.provider, model.model, enablePatch(false))))
                await actions.setProviderEnabled(provider.provider, false)
              }
            })
          },
        }),
        h("span", {}),
        ),
      ),
      expanded
        ? h("div", { className: "dsh-provider-body" },
          h("nav", { className: "dsh-tabs", role: "tablist" }, ...tabs.map((tab) => h("button", {
            key: tab,
            role: "tab",
            "aria-selected": page.tab === tab,
            className: page.tab === tab ? "dsh-tab-active" : "dsh-tab",
            onClick: () => setPage(selectTab(page, tab)),
          }, t(tab)))),
          content,
        )
        : null,
      )
    })),
  )
}
