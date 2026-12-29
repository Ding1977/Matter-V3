import test from 'node:test'
import assert from 'node:assert/strict'
import { clearUnsentAnnotationCount, confirmTabClose, requestTabCloseConfirm, resolveTabCloseConfirm, setUnsentAnnotationCount, subscribeTabCloseConfirm, unsentAnnotationCount } from '../src/client/apply/tabClose.ts'

test('unsent annotation counts gate tab close confirmation and async requests resolve once', async () => {
  setUnsentAnnotationCount('tab-a', 0)
  assert.equal(unsentAnnotationCount('tab-a'), 0)
  assert.equal(await confirmTabClose('tab-a', 'message'), true)
  setUnsentAnnotationCount('tab-a', 2)
  assert.equal(unsentAnnotationCount('tab-a'), 2)

  // No mounted listener and no native confirm: fail closed (keep the tab).
  assert.equal(await confirmTabClose('tab-a', 'fallback'), false)

  const seen: Array<{ count: number; message: string } | null> = []
  const off = subscribeTabCloseConfirm('tab-a', request => { seen.push(request) })
  assert.deepEqual(seen, [null])
  const pending = confirmTabClose('tab-a', 'fallback')
  const last = (): { count: number; message: string } | null => seen[seen.length - 1] ?? null
  assert.equal(last()?.count, 2)
  assert.equal(last()?.message, 'fallback')
  const duplicate = requestTabCloseConfirm('tab-a', { count: 9, message: 'dup' })
  resolveTabCloseConfirm('tab-a', true)
  assert.equal(await pending, true)
  assert.equal(await duplicate, true)
  assert.equal(last(), null)
  off()

  const carrier = globalThis as typeof globalThis & { confirm?: (message?: string) => boolean }
  const originalConfirm = carrier.confirm
  let asked = ''
  carrier.confirm = (message?: string) => { asked = message ?? ''; return false }
  try {
    assert.equal(await confirmTabClose('tab-a', 'native fallback'), false)
    assert.equal(asked, 'native fallback')
  } finally {
    if (originalConfirm === undefined) Reflect.deleteProperty(carrier, 'confirm')
    else carrier.confirm = originalConfirm
  }
  clearUnsentAnnotationCount('tab-a')
  assert.equal(unsentAnnotationCount('tab-a'), 0)
  setUnsentAnnotationCount('tab-b', 3)
  clearUnsentAnnotationCount('tab-b')
  assert.equal(unsentAnnotationCount('tab-b'), 0)
})
