import test from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/vendor/blocks/index.ts'
import { ApiError, type MailApi } from '../src/client/contract/api.ts'
import {
  DraftSaver,
  createRequestKey,
  draftFieldsKey,
  flushDraft,
  requestIdFor,
  type DraftFields,
  type DraftSaveSeed,
  type RequestSlots,
} from '../src/client/domain/draft-save.ts'

const P = (id: string, text: string): Block => ({
  id, rev: 1, type: 'paragraph', inline: text === '' ? [] : [{ type: 'text', text }],
})
const Q = (id: string, text: string): Block => ({
  id, rev: 1, type: 'paragraph', inline: [{ type: 'text', text }],
})

const replySeed: DraftSaveSeed = { accountId: 'acct-1', kind: 'reply', sourceMessageId: 'msg-1' }
const newSeed: DraftSaveSeed = { accountId: 'acct-1', kind: 'new' }

function fields(blocks: Block[], subject = '回复'): DraftFields {
  return { to: ['bob@example.net'], cc: [], bcc: [], subject, blocks }
}

test('request ids are reused only for the same immutable payload', () => {
  let next = 0
  const makeId = () => `id-${++next}`
  const slots: RequestSlots = { create: null, update: null, send: null }
  assert.equal(requestIdFor(slots, 'update', 'k1', makeId), 'id-1')
  assert.equal(requestIdFor(slots, 'update', 'k1', makeId), 'id-1')
  assert.equal(requestIdFor(slots, 'update', 'k2', makeId), 'id-2')
  assert.equal(requestIdFor(slots, 'send', 'k1', makeId), 'id-3')
  assert.equal(requestIdFor(slots, 'update', 'k2', makeId), 'id-2')
  const first = fields([P('p1', 'A')])
  const second = fields([P('p1', 'B')])
  assert.notEqual(createRequestKey(replySeed, first), createRequestKey(replySeed, second))
  assert.notEqual(draftFieldsKey(first), draftFieldsKey(second))
})

test('an in-flight edit survives a reply draft create and keeps the server quote', async () => {
  const quote = [Q('quote-1', '原文引用')]
  let releaseCreate: () => void = () => undefined
  const createGate = new Promise<void>(resolve => { releaseCreate = resolve })
  let markCreateStarted: () => void = () => undefined
  const createStarted = new Promise<void>(resolve => { markCreateStarted = resolve })
  let serverBlocks: Block[] = []
  let revision = 1
  const calls: Array<{ method: string; input: Record<string, unknown> }> = []
  const api: MailApi = async (method, input = {}) => {
    calls.push({ method, input })
    if (method === 'drafts/create') {
      markCreateStarted()
      await createGate
      serverBlocks = [...(input.blocks as Block[]), ...quote]
      revision = 1
      return { id: 'draft-1', revision, blocks: serverBlocks }
    }
    if (method === 'drafts/update') {
      assert.equal(input.expectedRevision, revision)
      revision += 1
      const incoming = input.blocks as Block[]
      serverBlocks = [...incoming.filter(block => !block.id.startsWith('quote-')), ...quote]
      return { id: 'draft-1', revision, blocks: serverBlocks }
    }
    throw new Error(`unexpected method ${method}`)
  }
  const initial = fields([P('p1', '第一版')])
  let editorBlocks: Block[] = initial.blocks
  const statuses: string[] = []
  const saver = new DraftSaver({
    api,
    seed: replySeed,
    getBlocks: () => editorBlocks,
    setBlocks: next => { editorBlocks = next },
    onStatus: status => { statuses.push(status) },
  })

  const first = saver.save(initial)
  await createStarted
  assert.equal(calls[0]?.method, 'drafts/create')
  assert.deepEqual(calls[0]?.input.blocks, initial.blocks)

  // The author keeps typing while the create request is unresolved.
  const editedBlocks = [P('p1', '在途编辑后的正文')]
  editorBlocks = editedBlocks
  const edited = fields(editedBlocks)
  const followUp = saver.save(edited)

  releaseCreate()
  assert.equal(await first, 'draft-1')
  assert.equal(await followUp, 'draft-1')

  assert.equal(calls.filter(call => call.method === 'drafts/create').length, 1)
  const updates = calls.filter(call => call.method === 'drafts/update')
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.input.expectedRevision, 1)
  assert.deepEqual(updates[0]?.input.blocks, editedBlocks)
  // The server-owned quote is appended without replacing the edit made in flight.
  assert.deepEqual(editorBlocks, [...editedBlocks, ...quote])
  assert.equal(saver.revision, 2)
  assert.equal(saver.isCurrent({ ...edited, blocks: editorBlocks }), true)

  // Reconciled state that already matches persisted content does not save again.
  await saver.save({ ...edited, blocks: editorBlocks })
  assert.equal(calls.length, 2)
  assert.deepEqual(statuses, ['saving', 'saved', 'saving', 'saved'])
})

test('a lost update response is replayed with the same request id for unchanged content', async () => {
  let revision = 1
  let serverBlocks: Block[] = [P('p1', 'A')]
  let dropNextResponse = true
  const replays = new Map<string, string>()
  const updateIds: string[] = []
  let nextId = 0
  const api: MailApi = async (method, input = {}) => {
    if (method === 'drafts/create') return { id: 'draft-1', revision, blocks: input.blocks }
    if (method === 'drafts/update') {
      const requestId = String(input.requestId)
      updateIds.push(requestId)
      const payload = JSON.stringify({ expectedRevision: input.expectedRevision, blocks: input.blocks })
      const prior = replays.get(requestId)
      if (prior !== undefined) {
        assert.equal(prior, payload)
        return { id: 'draft-1', revision, blocks: serverBlocks }
      }
      if (input.expectedRevision !== revision) {
        throw new ApiError('The draft has changed since it was loaded.', 'revision_conflict', 409, {
          id: 'draft-1', revision, state: 'open',
        })
      }
      revision += 1
      serverBlocks = input.blocks as Block[]
      replays.set(requestId, payload)
      if (dropNextResponse) {
        dropNextResponse = false
        throw new ApiError('无法连接邮件宿主。请检查连接后重试。', 'network', 0)
      }
      return { id: 'draft-1', revision, blocks: serverBlocks }
    }
    throw new Error(`unexpected method ${method}`)
  }
  let editorBlocks: Block[] = [P('p1', 'A')]
  const errors: unknown[] = []
  const saver = new DraftSaver({
    api,
    seed: replySeed,
    getBlocks: () => editorBlocks,
    setBlocks: next => { editorBlocks = next },
    onError: error => { errors.push(error) },
    makeRequestId: () => `req-${++nextId}`,
  })

  const initial = fields([P('p1', 'A')])
  const changed = fields([P('p1', 'B')])
  assert.equal(await saver.save(initial), 'draft-1')
  editorBlocks = changed.blocks
  assert.equal(await saver.save(changed), null)
  assert.equal(errors.length, 1)
  assert.equal(saver.revision, 1)

  // Retrying the same content reuses the request id and replays the accepted update.
  assert.equal(await saver.save(changed), 'draft-1')
  assert.equal(updateIds.length, 2)
  assert.equal(updateIds[0], updateIds[1])
  assert.equal(saver.revision, 2)
  assert.equal(saver.isCurrent(changed), true)

  assert.equal(await saver.save(changed), 'draft-1')
  assert.equal(updateIds.length, 2)
  assert.equal(revision, 2)
})

test('a new payload after a lost response gets a new request id and rebases once on revision conflict', async () => {
  let revision = 1
  let serverBlocks: Block[] = []
  let dropNextResponse = true
  const replays = new Map<string, string>()
  const updateLog: Array<{ expectedRevision: unknown; requestId: string; text: string }> = []
  let nextId = 0
  const api: MailApi = async (method, input = {}) => {
    if (method === 'drafts/create') {
      serverBlocks = input.blocks as Block[]
      return { id: 'draft-1', revision, blocks: serverBlocks }
    }
    if (method === 'drafts/update') {
      const requestId = String(input.requestId)
      const payload = JSON.stringify({ expectedRevision: input.expectedRevision, blocks: input.blocks })
      const firstBlock = (input.blocks as Block[])[0]
      const text = firstBlock?.type === 'paragraph' && firstBlock.inline[0]?.type === 'text' ? firstBlock.inline[0].text : ''
      updateLog.push({ expectedRevision: input.expectedRevision, requestId, text })
      const prior = replays.get(requestId)
      if (prior !== undefined) {
        assert.equal(prior, payload)
        return { id: 'draft-1', revision, blocks: serverBlocks }
      }
      if (input.expectedRevision !== revision) {
        throw new ApiError('The draft has changed since it was loaded.', 'revision_conflict', 409, {
          id: 'draft-1', revision, state: 'open',
        })
      }
      revision += 1
      serverBlocks = input.blocks as Block[]
      replays.set(requestId, payload)
      if (dropNextResponse) {
        dropNextResponse = false
        throw new ApiError('无法连接邮件宿主。请检查连接后重试。', 'network', 0)
      }
      return { id: 'draft-1', revision, blocks: serverBlocks }
    }
    throw new Error(`unexpected method ${method}`)
  }
  let editorBlocks: Block[] = [P('p1', 'A')]
  const errors: unknown[] = []
  const saver = new DraftSaver({
    api,
    seed: replySeed,
    getBlocks: () => editorBlocks,
    setBlocks: next => { editorBlocks = next },
    onError: error => { errors.push(error) },
    makeRequestId: () => `req-${++nextId}`,
  })

  const initial = fields([P('p1', 'A')])
  assert.equal(await saver.save(initial), 'draft-1')

  // First edit: the server applies revision 2 but the response is lost.
  editorBlocks = [P('p1', 'B')]
  assert.equal(await saver.save(fields(editorBlocks)), null)
  assert.equal(errors.length, 1)
  assert.equal(saver.revision, 1)

  // The author edits again. The payload key changed, so a new id is used; the
  // server's revision_conflict carries revision 2 and the update retries once.
  editorBlocks = [P('p1', 'C')]
  const edited = fields(editorBlocks)
  assert.equal(await saver.save(edited), 'draft-1')

  assert.equal(updateLog.length, 3)
  assert.equal(updateLog[0]?.expectedRevision, 1)
  assert.equal(updateLog[0]?.text, 'B')
  assert.equal(updateLog[1]?.expectedRevision, 1)
  assert.equal(updateLog[1]?.text, 'C')
  assert.equal(updateLog[2]?.expectedRevision, 2)
  assert.equal(updateLog[2]?.text, 'C')
  assert.equal(new Set(updateLog.map(entry => entry.requestId)).size, 3)
  assert.equal(saver.revision, 3)
  assert.deepEqual(serverBlocks, [P('p1', 'C')])
  assert.equal(saver.isCurrent(edited), true)
})

test('send requests reuse their idempotency key until the payload changes', async () => {
  let revision = 1
  const sends: Array<{ expectedRevision: unknown; requestId: string }> = []
  let dropSend = true
  const api: MailApi = async (method, input = {}) => {
    if (method === 'drafts/create') return { id: 'draft-1', revision, blocks: input.blocks }
    if (method === 'drafts/update') {
      assert.equal(input.expectedRevision, revision)
      revision += 1
      return { id: 'draft-1', revision, blocks: input.blocks }
    }
    if (method === 'send/request') {
      sends.push({ expectedRevision: input.expectedRevision, requestId: String(input.requestId) })
      if (dropSend) {
        dropSend = false
        throw new ApiError('无法连接邮件宿主。请检查连接后重试。', 'network', 0)
      }
      return { id: `request-${sends.length}` }
    }
    throw new Error(`unexpected method ${method}`)
  }
  let editorBlocks: Block[] = [P('p1', '正文')]
  const saver = new DraftSaver({
    api,
    seed: newSeed,
    getBlocks: () => editorBlocks,
    setBlocks: next => { editorBlocks = next },
  })

  const initial = fields(editorBlocks, '主题')
  await assert.rejects(
    saver.requestSend(initial),
    (error: unknown) => error instanceof ApiError && error.code === 'network',
  )
  // Retrying the same content reuses the send request id and skips the update.
  assert.deepEqual(await saver.requestSend(initial), { id: 'request-2' })
  assert.equal(sends.length, 2)
  assert.equal(sends[0]?.expectedRevision, 1)
  assert.equal(sends[1]?.expectedRevision, 1)
  assert.equal(sends[0]?.requestId, sends[1]?.requestId)

  // Editing changes the revision, so the next send uses a new request id.
  editorBlocks = [P('p1', '新正文')]
  assert.deepEqual(await saver.requestSend(fields(editorBlocks, '主题')), { id: 'request-3' })
  assert.equal(sends.length, 3)
  assert.equal(sends[2]?.expectedRevision, 2)
  assert.notEqual(sends[2]?.requestId, sends[0]?.requestId)
})

test('flushDraft waits for queued saves and persists edits made while waiting', async () => {
  let revision = 1
  let serverBlocks: Block[] = []
  let releaseInFlight: () => void = () => undefined
  const gate = new Promise<void>(resolve => { releaseInFlight = resolve })
  let markUpdateStarted: () => void = () => undefined
  const started = new Promise<void>(resolve => { markUpdateStarted = resolve })
  const calls: string[] = []
  const api: MailApi = async (method, input = {}) => {
    calls.push(method)
    if (method === 'drafts/create') {
      revision = 1
      serverBlocks = input.blocks as Block[]
      return { id: 'draft-1', revision, blocks: serverBlocks }
    }
    if (method === 'drafts/update') {
      assert.equal(input.expectedRevision, revision)
      if (calls.filter(call => call === 'drafts/update').length === 1) {
        markUpdateStarted()
        await gate
      }
      revision += 1
      serverBlocks = input.blocks as Block[]
      return { id: 'draft-1', revision, blocks: serverBlocks }
    }
    throw new Error(`unexpected method ${method}`)
  }
  let editorBlocks: Block[] = [P('p1', '已保存')]
  const saver = new DraftSaver({
    api,
    seed: newSeed,
    getBlocks: () => editorBlocks,
    setBlocks: next => { editorBlocks = next },
  })

  assert.equal(await saver.save(fields([P('p1', '已保存')])), 'draft-1')
  calls.length = 0

  const firstEdit = [P('p1', '第一次修改')]
  editorBlocks = firstEdit
  const inFlight = saver.save(fields(firstEdit))
  await started
  // An edit arrives while the first update is still in flight, and close asks to flush.
  editorBlocks = [P('p1', '关闭前最后的修改')]
  const flushing = flushDraft(saver, () => fields(editorBlocks))
  releaseInFlight()
  assert.equal(await inFlight, 'draft-1')
  assert.equal(await flushing, true)
  assert.deepEqual(calls, ['drafts/update', 'drafts/update'])
  assert.equal(revision, 3)
  assert.deepEqual(serverBlocks, [P('p1', '关闭前最后的修改')])
  assert.equal(saver.isCurrent(fields(editorBlocks)), true)

  calls.length = 0
  assert.equal(await flushDraft(saver, () => fields(editorBlocks)), true)
  assert.deepEqual(calls, [])
})

test('flushDraft returns false when the save fails so a close can stay open', async () => {
  const api: MailApi = async method => {
    if (method === 'drafts/create') throw new ApiError('无法连接邮件宿主。请检查连接后重试。', 'network', 0)
    throw new Error(`unexpected method ${method}`)
  }
  const saver = new DraftSaver({
    api,
    seed: newSeed,
    getBlocks: () => [P('p1', '保存失败')],
    setBlocks: () => undefined,
  })
  assert.equal(await flushDraft(saver, () => fields([P('p1', '保存失败')])), false)
})
