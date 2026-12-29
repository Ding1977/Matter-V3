import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseDocument } from 'yaml'

const root = join(import.meta.dirname, '..')

interface PatchRow {
  id: string
  name: string
  config?: Record<string, unknown>
}

interface PresetPlugin {
  id: string
  name: string
  config?: Record<string, unknown>
  disabled?: unknown
}

function loadPatch(): PatchRow[] {
  const text = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const doc = parseDocument(text, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ js: value }) }],
  })
  assert.deepEqual(doc.errors, [])
  const data = doc.toJSON() as unknown[]
  const layer = data.find((entry): entry is { insert: PatchRow[] } =>
    typeof entry === 'object' && entry !== null && Array.isArray((entry as { insert?: unknown }).insert))
  assert.ok(layer)
  assert.ok(Array.isArray(layer.insert))
  return layer.insert
}

function loadRows(): Array<Record<string, unknown>> {
  const text = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const doc = parseDocument(text, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ js: value }) }],
  })
  assert.deepEqual(doc.errors, [])
  return doc.toJSON() as Array<Record<string, unknown>>
}

function rowById(rows: Array<Record<string, unknown>>, id: string): Record<string, any> {
  const row = rows.find(entry => entry.id === id)
  assert.ok(row, `patch row ${id} present`)
  return row as Record<string, any>
}

test('cordis.patch.yml inserts the two-column sidebar fork, rail-only layout fork, host row, and two static presets', () => {
  const rows = loadPatch()
  assert.deepEqual(rows.map((row) => row.id), ['ui-sidebar-two-column', 'ui-layout-two-column', 'dsh-bots', 'preset-matter-bot', 'preset-matter-worker'])

  const inserted = loadRows().flatMap(e => Array.isArray(e.insert) ? e.insert as Array<Record<string, unknown>> : [])
  const forkRow = rowById(inserted, 'ui-sidebar-two-column')
  assert.equal(forkRow.name, './fork/ui-sidebar/lib/index.js')
  assert.deepEqual(forkRow.disabled, { js: "process.env.DSH_BOTS_SIDEBAR_SHELL === 'official'" })

  // Decision A: the official single-occupant ui-sidebar row is point-disabled by default and restored by official.
  const official = rowById(loadRows(), 'ui-sidebar')
  assert.equal(official.name, '@deepseek-ai/dsh-client-ui-sidebar')
  assert.deepEqual(official.disabled, { js: "process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'" })

  // Rail-only layout fork: the official ui-layout row is point-disabled by the same switch and the fork row
  // inserts under a new cordis id; its client bundle keeps the official package id so inject consumers resolve.
  const layoutFork = rowById(inserted, 'ui-layout-two-column')
  assert.equal(layoutFork.name, './fork/ui-layout/lib/index.js')
  assert.deepEqual(layoutFork.disabled, { js: "process.env.DSH_BOTS_SIDEBAR_SHELL === 'official'" })
  const officialLayout = rowById(loadRows(), 'ui-layout')
  assert.equal(officialLayout.name, '@deepseek-ai/dsh-client-ui-layout')
  assert.deepEqual(officialLayout.disabled, { js: "process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'" })

  const pluginRow = rows[2]
  assert.ok(pluginRow)
  assert.equal(pluginRow.name, '@matter/dsh-bots')
  assert.deepEqual(pluginRow.config, {})

  const presets = rows.slice(3)
  for (const row of presets) assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
  const matter = presets[0]
  const worker = presets[1]
  assert.ok(matter?.config && worker?.config)
  assert.equal(matter.config.id, 'matter-bot')
  assert.equal(matter.config.name, 'Matter Bot 模式')
  assert.equal(worker.config.id, 'matter-worker')
  assert.equal(worker.config.name, 'Matter Worker')
  assert.equal(typeof matter.config.order, 'number')
  assert.equal(typeof worker.config.order, 'number')
  assert.ok((matter.config.order as number) < (worker.config.order as number))

  // Published names move both presets out of the Built-in group into Custom,
  // and the patch never touches the registry default.
  assert.notEqual(matter.config.name, undefined)
  assert.notEqual(worker.config.name, undefined)
  assert.equal(JSON.stringify(rows).includes('selectedDefault'), false)
  assert.equal(JSON.stringify(rows).includes('"default"'), false)
})

test('matter-bot preset mounts the preset-tools row and has no session subagent tools', () => {
  const matter = loadPatch()[3]
  assert.ok(matter?.config)
  const plugins = matter.config.plugins as PresetPlugin[]
  assert.ok(Array.isArray(plugins))
  const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]))
  assert.equal(byId.size, plugins.length, 'preset child ids must be unique')
  for (const plugin of plugins) {
    assert.ok(
      plugin.name.startsWith('@deepseek-ai/') || plugin.name === 'cordis:group' || plugin.name === '@matter/dsh-bots/preset-tools',
    )
  }
  assert.equal(byId.get('persona')?.name, '@deepseek-ai/dsh-persona')
  assert.equal(byId.get('preset-tools')?.name, '@matter/dsh-bots/preset-tools')
  assert.equal(byId.has('tool-subagent'), false, 'coordinator preset drops session subagent tools by default')
  assert.equal(byId.has('tool-subagent-fork'), false, 'coordinator preset drops subagent_fork by default')
  assert.ok(byId.has('tool-ask-user'))
  assert.ok(byId.has('tool-schedule'))
  assert.ok(byId.has('skill-filesystem'))
  assert.ok(byId.has('tool-skill'))
  assert.equal(byId.has('tool-bash'), false, 'the coordinator preset keeps execution tools out')
  assert.equal(byId.has('tool-fs'), false)
  assert.equal(byId.has('tool-worker_start'), false, 'Bot tools are not pre-declared as preset plugin rows')
  assert.deepEqual(byId.get('tool-registry-native')?.config?.allow, [
    'ask_owner',
    'ask_user_question',
    'dispatch_worker',
    'list_agents',
    'read_answer',
    'schedule_create',
    'schedule_edit',
    'schedule_list',
    'schedule_view',
    'send_message',
    'set_state',
    'skill',
    'todo_write',
    'wait_agent',
  ])
})

test('matter-worker preset declares execution tools without delegation', () => {
  const worker = loadPatch()[4]
  assert.ok(worker?.config)
  const plugins = worker.config.plugins as PresetPlugin[]
  assert.ok(Array.isArray(plugins))
  const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]))
  assert.equal(byId.size, plugins.length, 'preset child ids must be unique')
  for (const plugin of plugins) {
    assert.ok(plugin.name.startsWith('@deepseek-ai/') || plugin.name === 'cordis:group')
  }
  assert.equal(byId.get('tool-fs')?.name, '@deepseek-ai/dsh-tool-fs')
  assert.equal(byId.get('tool-fs-search')?.name, '@deepseek-ai/dsh-tool-fs-search')
  assert.equal(byId.get('tool-bash')?.name, '@deepseek-ai/dsh-tool-bash')
  assert.deepEqual(byId.get('tool-bash')?.disabled, { js: "process.platform === 'win32'" })
  assert.equal(byId.get('tool-pwsh')?.name, '@deepseek-ai/dsh-tool-pwsh')
  assert.deepEqual(byId.get('tool-pwsh')?.disabled, { js: "process.platform !== 'win32'" })
  assert.ok(byId.has('tool-jobs'))
  assert.equal(byId.has('tool-subagent'), false, 'workers do not delegate')
  assert.deepEqual(byId.get('tool-registry-native')?.config?.allow, [
    'apply_patch',
    'bash',
    'edit',
    'glob',
    'grep',
    'job_kill',
    'job_list',
    'job_output',
    'pwsh',
    'read',
    'read_image',
    'skill',
    'todo_write',
    'write',
  ])
})
