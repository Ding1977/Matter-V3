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

test('cordis.patch.yml inserts the host row and two static presets', () => {
  const rows = loadPatch()
  assert.deepEqual(rows.map((row) => row.id), ['dsh-bots', 'preset-matter', 'preset-matter-worker'])

  const pluginRow = rows[0]
  assert.ok(pluginRow)
  assert.equal(pluginRow.name, '@matter/dsh-bots')
  assert.deepEqual(pluginRow.config, {})

  const presets = rows.slice(1)
  for (const row of presets) assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
  const matter = presets[0]
  const worker = presets[1]
  assert.ok(matter?.config && worker?.config)
  assert.equal(matter.config.id, 'matter')
  assert.equal(matter.config.name, 'Matter 模式')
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

test('matter preset declares coordinator tools and delegates only to matter-worker', () => {
  const matter = loadPatch()[1]
  assert.ok(matter?.config)
  const plugins = matter.config.plugins as PresetPlugin[]
  assert.ok(Array.isArray(plugins))
  const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]))
  assert.equal(byId.size, plugins.length, 'preset child ids must be unique')
  for (const plugin of plugins) {
    assert.ok(plugin.name.startsWith('@deepseek-ai/') || plugin.name === 'cordis:group')
  }
  assert.equal(byId.get('persona')?.name, '@deepseek-ai/dsh-persona')
  assert.equal(byId.get('tool-subagent')?.name, '@deepseek-ai/dsh-tool-subagent')
  assert.deepEqual(byId.get('tool-subagent')?.config?.allowedAgentPresets, ['matter-worker'])
  assert.equal(byId.get('tool-subagent')?.config?.agentPreset, 'matter-worker')
  assert.ok(byId.has('tool-ask-user'))
  assert.ok(byId.has('tool-schedule'))
  assert.ok(byId.has('skill-filesystem'))
  assert.ok(byId.has('tool-skill'))
  assert.equal(byId.has('tool-bash'), false, 'the coordinator preset keeps execution tools out')
  assert.equal(byId.has('tool-fs'), false)
})

test('matter-worker preset declares execution tools without delegation', () => {
  const worker = loadPatch()[2]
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
})
