/**
 * 撰写窗口的草稿保存协调器：串行化保存、把幂等键绑定到不可变请求负载，
 * 并把服务端权威的引用块合并回当前编辑器内容。
 *
 * 纯逻辑模块（不依赖 React/DOM），覆盖创建在途继续编辑、响应丢失后重试、
 * 无变化跳过更新与提交审核前的保存屏障。
 *
 * @module dsh-mail/client/domain/draft-save
 */
import type { Block } from '../../vendor/blocks/index.ts'
import type { MailApi } from '../contract/api.ts'
import { preserveQuotedBlocks } from '../../domain/block-guards.ts'
import { rid } from './format.ts'

/** 草稿的完整可编辑字段。 */
export interface DraftFields {
  readonly to: string[]
  readonly cc: string[]
  readonly bcc: string[]
  readonly subject: string
  readonly blocks: Block[]
}

/** 创建草稿所需的消息来源上下文。 */
export interface DraftSaveSeed {
  readonly accountId: string
  readonly kind: 'new' | 'reply' | 'reply_all' | 'forward'
  readonly sourceMessageId?: string
}

/** 幂等键类型。 */
export type DraftRequestKind = 'create' | 'update' | 'send'

/** 绑定到固定请求负载的一次幂等槽位。 */
export interface RequestSlot {
  readonly id: string
  readonly key: string
}

/** 三类请求各自的幂等槽位。 */
export interface RequestSlots {
  create: RequestSlot | null
  update: RequestSlot | null
  send: RequestSlot | null
}

/** 保存状态回调值。 */
export type DraftSaveStatus = 'saving' | 'saved' | 'error'

/** {@link DraftSaver} 的构造参数。 */
export interface DraftSaverOptions {
  readonly api: MailApi
  readonly seed: DraftSaveSeed
  /** Existing open draft (reply opened from the drafts list): saves update it instead of creating. */
  readonly draftId?: string
  readonly revision?: number
  /** 读取编辑器当前块树，用于合并服务端追加的引用块。 */
  readonly getBlocks: () => readonly Block[]
  /** 把合并后的块树（含服务端引用）写回编辑器，不标记为用户编辑。 */
  readonly setBlocks: (blocks: Block[]) => void
  readonly onStatus?: (status: DraftSaveStatus) => void
  readonly onError?: (error: unknown) => void
  /** 测试可注入确定性的请求 id 生成器。 */
  readonly makeRequestId?: () => string
}

/** 稳定内容键：字段或块变化都会改变它，用于跳过无变化保存。 */
export function draftFieldsKey(fields: DraftFields): string {
  return JSON.stringify({
    to: fields.to,
    cc: fields.cc,
    bcc: fields.bcc,
    subject: fields.subject,
    blocks: fields.blocks,
  })
}

/** 创建请求的不可变负载键。 */
export function createRequestKey(seed: DraftSaveSeed, fields: DraftFields): string {
  return JSON.stringify({
    accountId: seed.accountId,
    kind: seed.kind,
    ...(seed.sourceMessageId === undefined ? {} : { sourceMessageId: seed.sourceMessageId }),
    to: fields.to,
    cc: fields.cc,
    bcc: fields.bcc,
    subject: fields.subject,
    blocks: fields.blocks,
  })
}

/** 更新请求的不可变负载键：包含草稿 id、目标修订与完整字段。 */
export function updateRequestKey(draftId: string, expectedRevision: number, fields: DraftFields): string {
  return JSON.stringify({
    draftId,
    expectedRevision,
    to: fields.to,
    cc: fields.cc,
    bcc: fields.bcc,
    subject: fields.subject,
    blocks: fields.blocks,
  })
}

/** 提交审核请求的不可变负载键：同一修订上的重试复用原请求。 */
export function sendRequestKey(draftId: string, expectedRevision: number): string {
  return JSON.stringify({ draftId, expectedRevision })
}

/**
 * 为同一请求负载复用幂等 id；负载变化时生成新 id，避免旧 id 撞上
 * 服务端「同 id 不同内容」的冲突且让旧请求失去幂等重试能力。
 */
export function requestIdFor(
  slots: RequestSlots,
  kind: DraftRequestKind,
  key: string,
  makeId: () => string = rid,
): string {
  const current = slots[kind]
  if (current !== null && current.key === key) return current.id
  const id = makeId()
  slots[kind] = { id, key }
  return id
}

/** 服务端 revision_conflict 详情里的当前草稿修订。 */
interface ConflictDraft {
  readonly id: string
  readonly revision: number
  readonly state: string
}

function conflictDraft(error: unknown): ConflictDraft | null {
  if (error === null || typeof error !== 'object') return null
  const record = error as { code?: unknown; detail?: unknown }
  if (record.code !== 'revision_conflict') return null
  const detail = record.detail
  if (detail === null || typeof detail !== 'object') return null
  const draft = detail as { id?: unknown; revision?: unknown; state?: unknown }
  if (typeof draft.id !== 'string' || typeof draft.revision !== 'number' || typeof draft.state !== 'string') return null
  return { id: draft.id, revision: draft.revision, state: draft.state }
}

function cloneFields(fields: DraftFields): DraftFields {
  return {
    to: [...fields.to],
    cc: [...fields.cc],
    bcc: [...fields.bcc],
    subject: fields.subject,
    blocks: [...fields.blocks],
  }
}

/**
 * 保存屏障：等待已在途的保存，并持续保存直到读取到的最新字段已持久化。
 * 关闭窗口或提交前使用；等待期间的新编辑与回灌的引用块都会进入同一草稿。
 * @param saver - 草稿保存协调器。
 * @param currentFields - 读取最新可编辑字段（含等待期间发生的编辑）。
 * @returns 最新字段已持久化返回 true；某次保存失败返回 false。
 */
export async function flushDraft(saver: DraftSaver, currentFields: () => DraftFields): Promise<boolean> {
  for (;;) {
    const pending = saver.queue
    if (pending !== null) await pending.catch(() => null)
    const fields = currentFields()
    if (saver.isCurrent(fields)) return true
    const saved = await saver.save(fields)
    if (!saved) return false
  }
}

/**
 * 保存协调器：同一时间只有一个网络保存，服务端返回的引用块不会覆盖
 * 用户在途编辑，重复提交相同内容不会提升修订号。
 */
export class DraftSaver {
  private readonly api: MailApi
  private readonly seed: DraftSaveSeed
  private readonly getBlocks: () => readonly Block[]
  private readonly setBlocks: (blocks: Block[]) => void
  private readonly onStatus: ((status: DraftSaveStatus) => void) | undefined
  private readonly onError: ((error: unknown) => void) | undefined
  private readonly makeRequestId: () => string
  private readonly slots: RequestSlots = { create: null, update: null, send: null }
  private draftIdValue: string | null = null
  private revisionValue = 0
  private persistedKey: string | null = null
  private queueValue: Promise<string | null> | null = null

  constructor(options: DraftSaverOptions) {
    this.api = options.api
    this.seed = options.seed
    if (options.draftId !== undefined) {
      this.draftIdValue = options.draftId
      this.revisionValue = options.revision ?? 1
    }
    this.getBlocks = options.getBlocks
    this.setBlocks = options.setBlocks
    this.onStatus = options.onStatus
    this.onError = options.onError
    this.makeRequestId = options.makeRequestId ?? rid
  }

  /** 已创建草稿 id；尚未成功创建时为 null。 */
  get draftId(): string | null {
    return this.draftIdValue
  }

  /** 服务端已知的最新草稿修订号。 */
  get revision(): number {
    return this.revisionValue
  }

  /** 附件增删会提升服务端修订号；同步到本地避免下一次更新撞 revision_conflict。 */
  adoptRevision(revision: number): void {
    if (Number.isInteger(revision) && revision > this.revisionValue) this.revisionValue = revision
  }

  /** 最近一次排队保存的 promise；没有保存任务时为 null。 */
  get queue(): Promise<string | null> | null {
    return this.queueValue
  }

  /** 当前字段是否已经原样持久化到服务端（包含服务端引用块）。 */
  isCurrent(fields: DraftFields): boolean {
    return this.draftIdValue !== null && this.persistedKey === draftFieldsKey(fields)
  }

  /** 排队保存当前字段；失败时调用错误回调并返回 null。 */
  save(fields: DraftFields): Promise<string | null> {
    const snapshot = cloneFields(fields)
    const prior = this.queueValue ?? Promise.resolve(null)
    const run = prior.catch(() => null).then(() => this.saveNow(snapshot))
    this.queueValue = run
    return run
  }

  private async saveNow(fields: DraftFields): Promise<string | null> {
    if (this.isCurrent(fields)) return this.draftIdValue
    this.onStatus?.('saving')
    try {
      let returned: readonly Block[] | null
      if (this.draftIdValue === null) {
        const requestId = requestIdFor(this.slots, 'create', createRequestKey(this.seed, fields), this.makeRequestId)
        const input: Record<string, unknown> = {
          accountId: this.seed.accountId,
          kind: this.seed.kind,
          requestId,
          to: fields.to,
          cc: fields.cc,
          bcc: fields.bcc,
          subject: fields.subject,
          blocks: fields.blocks,
        }
        if (this.seed.sourceMessageId !== undefined) input.sourceMessageId = this.seed.sourceMessageId
        const created = await this.api('drafts/create', input) as { id?: unknown; revision?: unknown; blocks?: unknown } | null
        if (typeof created?.id !== 'string' || created.id === '') throw new Error('Invalid draft create response.')
        this.draftIdValue = created.id
        this.revisionValue = typeof created.revision === 'number' ? created.revision : 1
        returned = Array.isArray(created.blocks) ? created.blocks as Block[] : null
      } else {
        returned = await this.updateExisting(fields)
      }
      // 先记下已持久化内容键，避免响应后的重渲染误判为未保存；服务端返回的
      // 引用块属于已保存状态，在途期间的编辑仍保留为待保存内容。
      const persistedBlocks = preserveQuotedBlocks(returned ?? [], fields.blocks)
      this.persistedKey = draftFieldsKey({ ...fields, blocks: persistedBlocks })
      this.reconcileServerBlocks(returned)
      this.onStatus?.('saved')
      return this.draftIdValue
    } catch (error) {
      this.onStatus?.('error')
      this.onError?.(error)
      return null
    }
  }

  private async updateExisting(fields: DraftFields): Promise<readonly Block[] | null> {
    const draftId = this.draftIdValue
    if (draftId === null) throw new Error('Draft id is missing.')
    let expected = this.revisionValue
    let updated: unknown
    try {
      updated = await this.api('drafts/update', {
        draftId,
        expectedRevision: expected,
        ...fields,
        requestId: requestIdFor(this.slots, 'update', updateRequestKey(draftId, expected, fields), this.makeRequestId),
      })
    } catch (error) {
      const current = conflictDraft(error)
      if (current === null || current.id !== draftId || current.state !== 'open' || current.revision <= expected) throw error
      // 上一次更新可能已在服务端生效但响应丢失；采用最新修订重试一次当前字段。
      expected = current.revision
      this.revisionValue = expected
      updated = await this.api('drafts/update', {
        draftId,
        expectedRevision: expected,
        ...fields,
        requestId: requestIdFor(this.slots, 'update', updateRequestKey(draftId, expected, fields), this.makeRequestId),
      })
    }
    const record = updated as { revision?: unknown; blocks?: unknown } | null
    this.revisionValue = typeof record?.revision === 'number' ? record.revision : expected + 1
    return Array.isArray(record?.blocks) ? record.blocks as Block[] : null
  }

  /** 用服务端返回的引用块合并当前树；不覆盖用户在请求在途时的编辑。 */
  private reconcileServerBlocks(returned: readonly Block[] | null): void {
    if (returned === null) return
    const current = this.getBlocks()
    const merged = preserveQuotedBlocks(returned, current)
    if (JSON.stringify(merged) === JSON.stringify(current)) return
    this.setBlocks(merged)
  }

  /**
   * 先保存当前字段，再以同一修订提交发送确认请求；重复调用相同内容时
   * 跳过更新并复用上一次请求 id，使响应丢失后的重试可被服务端重放。
   */
  async requestSend(fields: DraftFields): Promise<{ readonly id?: string } | null> {
    const id = await this.save(fields)
    if (id === null) return null
    const expected = this.revisionValue
    const requestId = requestIdFor(this.slots, 'send', sendRequestKey(id, expected), this.makeRequestId)
    return await this.api('send/request', { draftId: id, expectedRevision: expected, requestId }) as { readonly id?: string } | null
  }
}
