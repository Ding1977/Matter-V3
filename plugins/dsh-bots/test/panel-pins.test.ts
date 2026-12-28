/** B1 pin persistence tests: fork-owned localStorage key, order, reload survival, and malformed storage fallback. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPanelPins, FIXED_PANEL_ID, PINNED_PANELS_STORAGE_KEY } from '../fork/ui-sidebar/src/client/panel-pins.ts'

/** In-memory storage double for the fork pin key. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
}

test('pins persist in the fork key in pin order and survive a reload (new createPanelPins over the same storage)', () => {
  const storage = memoryStorage()
  const pins = createPanelPins(storage)
  assert.deepEqual(pins.pinned.getSnapshot(), [])

  pins.setPinned('matter-docs', true)
  pins.setPinned('schedules', true)
  assert.deepEqual(pins.pinned.getSnapshot(), ['matter-docs', 'schedules'])
  assert.deepEqual(JSON.parse(storage.data.get(PINNED_PANELS_STORAGE_KEY) ?? 'null'), ['matter-docs', 'schedules'])

  // Reload: a fresh pin list reads the same key.
  const reloaded = createPanelPins(storage)
  assert.deepEqual(reloaded.pinned.getSnapshot(), ['matter-docs', 'schedules'])

  // Unpinning is persisted too: a later reload no longer lists the id.
  reloaded.setPinned('matter-docs', false)
  assert.deepEqual(reloaded.pinned.getSnapshot(), ['schedules'])
  assert.deepEqual(createPanelPins(storage).pinned.getSnapshot(), ['schedules'])
})

test('setPinned is idempotent, ignores the fixed panel, and notifies subscribers once per change', () => {
  const storage = memoryStorage()
  const pins = createPanelPins(storage)
  let notifications = 0
  const unsubscribe = pins.pinned.subscribe(() => { notifications += 1 })

  pins.setPinned('matter-docs', true)
  pins.setPinned('matter-docs', true)
  pins.setPinned('matter-docs', false)
  pins.setPinned('matter-docs', false)
  assert.equal(notifications, 2)
  assert.deepEqual(pins.pinned.getSnapshot(), [])

  pins.setPinned(FIXED_PANEL_ID, true)
  pins.setPinned(FIXED_PANEL_ID, false)
  assert.deepEqual(pins.pinned.getSnapshot(), [])
  assert.equal(storage.data.get(PINNED_PANELS_STORAGE_KEY), '[]')
  unsubscribe()
  pins.setPinned('schedules', true)
  assert.equal(notifications, 2)
})

test('malformed JSON, non-array values, non-string entries and failing storage fall back without throwing', () => {
  for (const raw of ['not json', '{"a":1}', '"matter-docs"', '42', 'null']) {
    const pins = createPanelPins(memoryStorage({ [PINNED_PANELS_STORAGE_KEY]: raw }))
    assert.deepEqual(pins.pinned.getSnapshot(), [], `stored value ${raw} falls back to empty`)
  }
  // Non-string entries and the fixed id are dropped; duplicates collapse.
  const mixed = createPanelPins(memoryStorage({
    [PINNED_PANELS_STORAGE_KEY]: JSON.stringify(['matter-docs', 7, null, 'matter-docs', FIXED_PANEL_ID, '', 'schedules']),
  }))
  assert.deepEqual(mixed.pinned.getSnapshot(), ['matter-docs', 'schedules'])

  // Unreadable storage: read throws, write throws; the in-memory list still works.
  const broken = {
    getItem: () => { throw new Error('storage blocked') },
    setItem: () => { throw new Error('storage blocked') },
  }
  const blocked = createPanelPins(broken)
  assert.deepEqual(blocked.pinned.getSnapshot(), [])
  blocked.setPinned('matter-docs', true)
  assert.deepEqual(blocked.pinned.getSnapshot(), ['matter-docs'])

  // No storage at all (SSR / tests): memory-only, never throws.
  const memoryOnly = createPanelPins()
  memoryOnly.setPinned('matter-docs', true)
  assert.deepEqual(memoryOnly.pinned.getSnapshot(), ['matter-docs'])
})
