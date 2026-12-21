import type { ReactNode } from "react"
import css from "./AgentChannel.module.css"
import { useUiCopy, type UiTranslate } from "./ui-copy.ts"
import { formatMicrosAsUsd, summarizeUsage, type UsageSummary } from "./usage-ledger.ts"

/** Props for the read-only explicit usage and cost-caliber section. */
export interface UsageLedgerProps {
  /** Raw GET detail `usage` value; malformed or missing values remain unknown rather than crashing the panel. */
  readonly usage?: unknown
  /** Optional DSH locale translator; standalone renders default to Chinese. */
  readonly t?: UiTranslate
}

/**
 * Render the explicit provider ledger with strict monetary versus non-monetary semantics.
 * @param props - channel detail usage projection.
 * @returns read-only native React section.
 */
export function UsageLedger({ usage, t: translate }: UsageLedgerProps): ReactNode {
  const t = translate ?? useUiCopy()
  const summary: UsageSummary = summarizeUsage(usage)
  return <section className={css.usageLedger} data-channel-usage-ledger="true" data-usage-total={String(summary.totalRecords)} aria-label={t("显式用量与费用口径")}>
    <h4 className={css.subsectionTitle}>{t("显式用量与费用口径")}</h4>
    {summary.totalRecords === 0
      ? <p className={css.usageEmpty} data-usage-empty="true">{t("尚无显式用量记录；缺失成本不会按 0 显示。")}</p>
      : <>
        <p className={css.usageSummary} data-usage-cost-summary={summary.knownCostMicros === null ? "none" : "reported"}>{t("已报告成本合计：")}{summary.knownCostMicros === null ? t("无可汇总值") : `${summary.knownCostMicros.toString()} µUSD（${formatMicrosAsUsd(summary.knownCostMicros)} USD）`}
          {" · "}{t("显式上报 ")}{String(summary.reportedCostRows)}{t(" 条 · 未知 ")}{String(summary.unknownCostRows)}{t(" 条（未计入合计）")}</p>
        <p className={css.hint} data-usage-nonmonetary-summary="true">{t("token units 有报告 ")}{String(summary.reportedTokenRows)}{t(" 条 / 未知 ")}{String(summary.unknownTokenRows)}{t(" 条，仅按各 provider 原始单位逐条展示，不跨来源合计、不视为货币；工具调用有报告 ")}{String(summary.reportedToolCallRows)}{t(" 条 / 未知 ")}{String(summary.unknownToolCallRows)}{t(" 条。")}</p>
        <ul className={css.usageRows} data-usage-list="true" aria-label={t("显式用量记录")}>
          {summary.rows.map(row => <li key={`${String(row.index)}:${row.handoffId ?? "unknown"}:${row.attemptCount === undefined ? "unknown" : String(row.attemptCount)}`} className={css.usageRow} data-usage-row={`${row.handoffId ?? "unknown"}:${row.attemptCount === undefined ? "unknown" : String(row.attemptCount)}:${String(row.index)}`} data-usage-handoff={row.handoffId ?? "unknown"} data-usage-attempt={row.attemptCount === undefined ? "unknown" : String(row.attemptCount)} data-usage-source={row.source ?? "unknown"}>
            <div className={css.usageRowHead}>
              <span className={css.usageRecord} data-usage-record="true">{row.handoffId ?? t("未注明 Handoff")}{t(" · attempt ")}{row.attemptCount === undefined ? t("未知") : String(row.attemptCount)}</span>
              <span className={css.usageRecordedAt} data-usage-recorded-at="true">{row.recordedAt === undefined ? t("记录时间未注明") : <>{t("记录时间 ")}{String(row.recordedAt)}</>}</span>
            </div>
            <code className={css.usageSource} data-usage-source-label={row.source ?? "unknown"}>{row.source ?? t("来源未注明")}</code>
            <div className={css.usageMetrics}>
              <span className={css.usageMetric}>{t("Token units（非货币） ")}<span className={css.usageValue} data-usage-token={row.tokenUnits === undefined ? "unknown" : "reported"}>{row.tokenUnits === undefined ? <span className={css.usageUnknown}>{t("未知")}</span> : String(row.tokenUnits)}</span></span>
              <span className={css.usageMetric}>{t("工具调用 ")}<span className={css.usageValue} data-usage-tool-calls={row.toolCalls === undefined ? "unknown" : "reported"}>{row.toolCalls === undefined ? <span className={css.usageUnknown}>{t("未知")}</span> : String(row.toolCalls)}</span></span>
              <span className={css.usageMetric}>{t("显式成本 ")}<span className={css.usageValue} data-usage-cost={row.costMicros === undefined ? "unknown" : "reported"}>{row.costMicros === undefined ? <span className={css.usageUnknown}>{t("未知（provider 未报告）")}</span> : `${String(row.costMicros)} µUSD`}</span></span>
            </div>
          </li>)}
        </ul>
      </>}
    <p className={css.hint} data-usage-caliber="true">{t("口径：成本只接受 provider 显式上报的非负整数微美元（µUSD，1 USD = 1,000,000 µUSD）；不换汇、不由 token units 或工具调用推算，DSH 等未报告的成本保持未知而非 0；0 仅在 provider 明确上报 0 时显示。合计数只累加显式成本行。")}</p>
  </section>
}
