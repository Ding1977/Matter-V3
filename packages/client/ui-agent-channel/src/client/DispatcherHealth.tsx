import type { ReactNode } from "react"
import css from "./AgentChannel.module.css"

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
}

/**
 * Render durable leader-lease health as one read-only native section; expiry comes from the domain snapshot, never a client timer.
 * @param props - optional sanitized dispatcher health projection.
 * @returns native React section, or null when the caller has no owner projection.
 */
export function DispatcherHealth({ health }: DispatcherHealthProps): ReactNode {
  if (health === undefined || health === null) return null
  const stateLabel = health.state === "active" ? "主节点活跃" : health.state === "expired" ? "主节点租约已过期" : health.state === "released" ? "主节点已释放，等待接任" : "尚无主节点租约"
  const tone = health.state === "active" ? css.stateApproved : health.state === "expired" ? css.statePending : css.stateNeutral
  return <section className={css.approvalHistory} data-dispatcher-health={health.state} aria-label="Webhook Dispatcher Leader 健康">
    <h4 className={css.subsectionTitle}>Webhook Dispatcher · Leader 健康</h4>
    <p className={css.meta} data-dispatcher-state={health.state}><span className={tone}>{stateLabel}</span> · 观测时刻 {String(health.observedAt)} · 剩余租期 {String(Math.max(0, health.remainingMs))} ms</p>
    {health.leaderId !== undefined && <p className={css.meta} data-dispatcher-leader={health.leaderId}>主节点标识 {health.leaderId} · fencing token {String(health.fencingToken ?? 0)}</p>}
    {health.leaseExpiresAt !== undefined && <p className={css.meta}>租约到期 {String(health.leaseExpiresAt)} · 获得 {String(health.acquiredAt ?? 0)} · 最近续租 {String(health.renewedAt ?? 0)}</p>}
    <p className={css.hint}>只读治理投影：来自持久 dispatcher lease 与领域时钟，不含凭据，不参与选主或发送。active 仅表示观测时刻租约未过期；expired 后由下一实例接任并递增 fencing token。</p>
  </section>
}
