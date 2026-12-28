import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildTour } from '../src/host/tour.ts'
import { buildWorkspaceMap } from '../src/host/workspace-map.ts'

function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ce-map-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'docs'), { recursive: true })
  mkdirSync(join(root, 'tests'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'dep'), { recursive: true })
  mkdirSync(join(root, 'assets'), { recursive: true })
  writeFileSync(join(root, 'package.json'), '{"name":"demo","scripts":{"test":"node --test"}}')
  writeFileSync(join(root, 'README.md'), '# Demo\n\n这是一个演示项目。\n')
  writeFileSync(join(root, 'src', 'index.ts'), [
    "import { formatName } from './helper'",
    '',
    'export function apply(name: string): string {',
    '  return formatName(name)',
    '}',
    '',
    'export function main(): void {',
    '  console.log(apply(\'demo\'))',
    '}',
  ].join('\n'))
  writeFileSync(join(root, 'src', 'helper.ts'), [
    'export function formatName(name: string): string {',
    '  return name.trim()',
    '}',
    '',
    'export function other(): number {',
    '  return 42',
    '}',
  ].join('\n'))
  writeFileSync(join(root, 'tests', 'helper.test.ts'), 'export const trivial = 1\n')
  writeFileSync(join(root, 'docs', 'guide.md'), '# 指南\n')
  writeFileSync(join(root, 'node_modules', 'dep', 'index.js'), 'module.exports = 1\n')
  writeFileSync(join(root, 'assets', 'logo.png'), Buffer.from([0, 1, 2, 3]))
  return root
}

test('structure map gives every layer a Chinese role, badges, parts and evidence', () => {
  const root = makeTree()
  try {
    const map = buildWorkspaceMap(root, { now: () => 1234 })
    assert.equal(map.root, root)
    assert.equal(map.name, root.split('/').pop())
    assert.match(map.role, /项目根目录/)
    assert.equal(map.generatedAt, 1234)
    assert.ok(map.stats.files >= 6)
    assert.ok(map.stats.codeFiles >= 2)
    assert.ok(map.stats.skipped.includes('node_modules'))

    const src = map.children.find(node => node.name === 'src')
    assert.ok(src)
    assert.equal(src.kind, 'directory')
    assert.match(src.role, /源代码目录/)
    assert.ok(src.badges.includes('entry'))
    const index = src.children?.find(node => node.name === 'index.ts')
    assert.ok(index)
    assert.equal(index.kind, 'file')
    assert.equal(index.path, join(root, 'src', 'index.ts'))
    assert.ok(index.badges.includes('entry'))
    assert.match(index.role, /入口文件/)
    assert.ok(index.children && index.children.length > 0)
    const applyPart = index.children.find(part => part.kind === 'section' && part.name === 'apply')
    assert.ok(applyPart)
    assert.equal(applyPart.line?.startLine, 3)
    assert.equal(applyPart.line?.endLine, 5)
    assert.match(applyPart.role, /第 3–5 行/)
    assert.equal(applyPart.path, join(root, 'src', 'index.ts'))

    const docs = map.children.find(node => node.name === 'docs')
    assert.ok(docs)
    assert.match(docs.role, /文档目录/)
    const guide = docs.children?.find(node => node.name === 'guide.md')
    assert.ok(guide)
    assert.equal(guide.badges[0], 'peripheral')

    const tests = map.children.find(node => node.name === 'tests')
    assert.ok(tests)
    assert.match(tests.role, /测试目录/)
    const testFile = tests.children?.find(node => node.name === 'helper.test.ts')
    assert.ok(testFile)
    assert.match(testFile.role, /测试文件/)

    const assets = map.children.find(node => node.name === 'assets')
    assert.ok(assets)
    assert.ok(!assets.children?.some(node => node.name.endsWith('.png')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('structure map truncates at maxFiles and skips build/dependency folders', () => {
  const root = makeTree()
  try {
    const map = buildWorkspaceMap(root, { maxFiles: 1, now: () => 1 })
    assert.equal(map.stats.truncated, true)
    assert.ok(map.stats.files <= 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('guided tour builds 5-10 evidence-backed steps starting at the entry file', () => {
  const root = makeTree()
  try {
    const tour = buildTour(root, { now: () => 99 })
    assert.equal(tour.generatedAt, 99)
    assert.ok(tour.steps.length >= 5, `expected at least 5 steps, got ${tour.steps.length}`)
    assert.ok(tour.steps.length <= 10)
    assert.equal(tour.steps[0]!.path, join(root, 'src', 'index.ts'))
    assert.equal(tour.steps[0]!.kind, 'entry')
    assert.ok(tour.steps[0]!.startLine >= 1)
    assert.match(tour.steps[0]!.evidence, /第 \d+–\d+ 行/)
    const paths = new Set(tour.steps.map(step => step.path))
    assert.ok(paths.has(join(root, 'src', 'index.ts')))
    assert.ok(paths.has(join(root, 'src', 'helper.ts')))
    for (const step of tour.steps) {
      assert.ok(step.order >= 1)
      assert.ok(step.startLine >= 1)
      assert.ok(step.endLine >= step.startLine)
      assert.ok(step.description.includes('依据：第'))
      assert.ok(step.title.length > 0)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('guided tour explains honestly when no entry file or code exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ce-tour-'))
  try {
    mkdirSync(join(root, 'calc'), { recursive: true })
    writeFileSync(join(root, 'calc', 'calc.ts'), [
      'export function add(a: number, b: number): number { return a + b }',
      'export function sub(a: number, b: number): number { return a - b }',
      'export function mul(a: number, b: number): number { return a * b }',
      'export function div(a: number, b: number): number { return a / b }',
      'export function pow(a: number, b: number): number { return a ** b }',
    ].join('\n'))
    const tour = buildTour(root, { now: () => 1 })
    assert.ok(tour.steps.length >= 5)
    assert.ok(tour.note?.includes('未识别到常规入口文件'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const empty = mkdtempSync(join(tmpdir(), 'dsh-ce-tour-empty-'))
  try {
    writeFileSync(join(empty, 'notes.md'), '# notes\n')
    const tour = buildTour(empty, { now: () => 2 })
    assert.equal(tour.steps.length, 0)
    assert.ok(tour.note?.includes('没有扫描到可解析的代码文件'))
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})
