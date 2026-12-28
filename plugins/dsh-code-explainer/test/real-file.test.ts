import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Config, type Config as ExplainerConfig } from '../src/host/config.ts'
import { ExplainerEngine } from '../src/host/explainer.ts'
import { buildTour } from '../src/host/tour.ts'
import { buildWorkspaceMap } from '../src/host/workspace-map.ts'

const pluginRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const repoRoot = resolve(pluginRoot, '..', '..')
const botsHostEntry = join(repoRoot, 'plugins', 'dsh-bots', 'src', 'host', 'index.ts')
const botsHostRemote = join(repoRoot, 'plugins', 'dsh-bots', 'src', 'host', 'remote.ts')
const botsRoot = join(repoRoot, 'plugins', 'dsh-bots')

test('real Matter repository files: dsh-bots host entry, remote, structure map and tour', async () => {
  if (!existsSync(botsHostEntry) || !existsSync(botsHostRemote)) {
    // The sibling plugin is part of this repository baseline; skip only if the probe worktree is partial.
    return
  }
  const cache = mkdtempSync(join(tmpdir(), 'dsh-ce-real-'))
  try {
    const config = Config({
      modelMode: 'off', cacheDir: cache, maxFileBytes: 262_144,
      dshModelTimeoutMs: 5_000, gatewayTimeoutMs: 5_000,
    } as never) as ExplainerConfig
    const engine = new ExplainerEngine({
      config, llmAccess: () => ({}), env: {}, now: () => 9, log: () => {},
    })
    const entry = await engine.explainFile({ path: botsHostEntry })
    assert.equal(entry.classification.kind, 'entry')
    assert.ok(entry.classification.badges.includes('entry'))
    assert.equal(entry.model.isModel, false)
    assert.equal(entry.model.label, '未接模型')
    const applyBlock = entry.blocks.find(block => block.name === 'apply')
    assert.ok(applyBlock, 'host entry apply function must be parsed')
    assert.ok(applyBlock.startLine > 300)
    assert.ok(applyBlock.role.includes('入口函数') || applyBlock.role.includes('函数'))
    assert.equal(applyBlock.evidence.startLine, applyBlock.startLine)
    assert.equal(applyBlock.evidence.endLine, applyBlock.endLine)
    assert.ok(entry.glossary.some(hit => hit.term === 'function'))
    assert.ok(entry.imports.includes('@deepseek-ai/cordis'))
    assert.ok(entry.blocks.length > 5)

    const remote = await engine.explainFile({ path: botsHostRemote })
    assert.equal(remote.classification.kind, 'code')
    assert.ok(remote.blocks.some(block => block.kind === 'class' && block.name === 'BotAdminService'))
    assert.ok(remote.blocks.some(block => block.kind === 'method' && block.name.startsWith('BotAdminService.')))
    assert.ok(remote.glossary.some(hit => hit.term === 'interface'))
    assert.ok(remote.contentHash.length === 64)
    // Second call is served by the disk cache.
    const remoteAgain = await engine.explainFile({ path: botsHostRemote })
    assert.equal(remoteAgain.fromCache, true)
    assert.equal(remoteAgain.contentHash, remote.contentHash)

    const map = buildWorkspaceMap(botsRoot, { now: () => 10, maxFiles: 500 })
    assert.match(map.role, /项目根目录「dsh-bots」/)
    assert.ok(map.stats.files > 10)
    const src = map.children.find(node => node.name === 'src')
    assert.ok(src)
    assert.match(src.role, /源代码目录/)
    const hostDir = src.children?.find(node => node.name === 'host')
    assert.ok(hostDir)
    const hostIndex = hostDir.children?.find(node => node.name === 'index.ts')
    assert.ok(hostIndex)
    assert.ok(hostIndex.badges.includes('entry'))
    assert.ok(hostIndex.children?.some(part => part.name === 'apply'))

    const tour = buildTour(botsRoot, { now: () => 11, maxSteps: 10 })
    assert.ok(tour.steps.length >= 5 && tour.steps.length <= 10)
    assert.equal(tour.steps[0]!.path, botsHostEntry)
    assert.ok(tour.steps[0]!.evidence.includes('index.ts'))
    assert.ok(tour.steps.slice(1).some(step => step.kind === 'import'))
    assert.ok(tour.steps.some(step => step.path !== botsHostEntry))
    for (const step of tour.steps) {
      assert.ok(step.startLine >= 1 && step.endLine >= step.startLine)
      assert.ok(existsSync(step.path))
    }
    // Source file untouched.
    assert.ok(readFileSync(botsHostEntry, 'utf8').length > 1000)
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
})
