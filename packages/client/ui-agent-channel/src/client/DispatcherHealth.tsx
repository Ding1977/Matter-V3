import type { ReactNode } from "react"
import css from "./AgentChannel.module.css"
import { useUiCopy, type UiTranslate } from "./ui-copy.ts"

/** Non-secret owner projection returned by GET detail or the dispatcherHealth action. */
export interface DispatcherHealthView {
  readonly state: "active" | "expired" | "released" | "unclaimed"
  readonly observedAt: number
  readonly remainingMs: number
  readonly leaderId?: string
  readonly fencingToken?: number
  readonly leaseExpiresAt?: number
  readonly acquiredAt?: number
  readonly renewedAt?: number
}

/** Props for the read-only webhook-dispatcher leader health section. */
export interface DispatcherHealthProps {
  /** Optional because GET omits it for non-owner callers and older read models. */
  readonly health?: DispatcherHealthView | null
  /** Optional DSH locale translator; standalone renders default to Chinese. */
  readonly t?: UiTranslate
}

/**
 * Render durable leader-lease health as one read-only native section; expiry comes from the domain snapshot, never a client timer.
 * @param props - optional sanitized dispatcher health projection.
 * @returns native React section, or null when the caller has no owner projection.
 */
export function DispatcherHealth({ health, t: translate }: DispatcherHealthProps): ReactNode {
  const t = translate ?? useUiCopy()
  if (health === undefined || health === null) return null
  const stateLabel = health.state === "active" ? t("主节点活跃") : health.state === "expired" ? t("主节点租约已过期") : health.state === "released" ? t("主节点已释放，等待接任") : t("尚无主节点租约")
  const tone = health.state === "active" ? css.stateApproved : health.state === "expired" ? css.statePending : css.stateNeutral
  return <section className={css.approvalHistory} data-dispatcher-health={health.state} aria-label={t("Webhook Dispatcher Leader 健康")}>
    <h4 className={css.subsectionTitle}>{t("Webhook Dispatcher · Leader 健康")}</h4>
    <p className={css.meta} data-dispatcher-state={health.state}><span className={tone}>{stateLabel}</span>{t(" · 观测时刻 ")}{String(health.observedAt)}{t(" · 剩余租期 ")}{String(Math.max(0, health.remainingMs))}{t(" ms")}</p>
    {health.leaderId !== undefined && <p className={css.meta} data-dispatcher-leader={health.leaderId}>{t("主节点标识 ")}{health.leaderId}{t(" · fencing token ")}{String(health.fencingToken ?? 0)}</p>}
    {health.leaseExpiresAt !== undefined && <p className={css.meta}>{t("租约到期 ")}{String(health.leaseExpiresAt)}{t(" · 获得 ")}{String(health.acquiredAt ?? 0)}{t(" · 最近续租 ")}{String(health.renewedAt ?? 0)}</p>}
    <p className={css.hint}>{t("只读治理投影：来自持久 dispatcher lease 与领域时钟，不含凭据，不参与选主或发送。active 仅表示观测时刻租约未过期；expired 后由下一实例接任并递增 fencing token。")}</p>
  </section>
}
