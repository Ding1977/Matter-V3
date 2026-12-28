import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  analyzeSource,
  classifyPath,
  detectLanguage,
  findGlossaryHits,
  locateSelection,
  resolveLocalImport,
} from '../src/host/analyzer.ts'

const SAMPLE = `/**
 * 示例模块：演示解析。
 */
import { helper } from './helper'
import path from 'node:path'

export interface Options {
  name: string
}

export const LIMIT = 10

export function greet(name: string): string {
  return helper(name)
}

export class Counter {
  value = 0
  increment(step: number): void {
    this.value += step
  }
}

// trailing comment

const nested = { a: 1, b: { c: 2 } }
`

test('analyzer extracts imports, declarations, methods, comments with 1-based ranges', () => {
  const analysis = analyzeSource('/repo/src/greeter.ts', SAMPLE)
  assert.equal(analysis.language, 'typescript')
  assert.equal(analysis.totalLines, SAMPLE.split('\n').length - 1)
  assert.equal(analysis.contentHash.length, 64)
  assert.deepEqual(analysis.imports, ['./helper', 'node:path'])
  assert.ok(analysis.exports.includes('Options'))
  assert.ok(analysis.exports.includes('LIMIT'))
  assert.ok(analysis.exports.includes('greet'))
  assert.ok(analysis.exports.includes('Counter'))

  const header = analysis.blocks.find(block => block.kind === 'header')
  assert.ok(header)
  assert.equal(header.startLine, 1)
  assert.equal(header.endLine, 3)

  const imports = analysis.blocks.find(block => block.kind === 'imports')
  assert.ok(imports)
  assert.equal(imports.startLine, 4)
  assert.equal(imports.endLine, 5)
  assert.ok(imports.name.includes('导入'))

  const options = analysis.blocks.find(block => block.name === 'Options')
  assert.ok(options)
  assert.equal(options.kind, 'type')
  assert.equal(options.startLine, 7)
  assert.equal(options.endLine, 9)
  assert.equal(options.exported, true)

  const greet = analysis.blocks.find(block => block.name === 'greet')
  assert.ok(greet)
  assert.equal(greet.kind, 'function')
  assert.equal(greet.startLine, 13)
  assert.equal(greet.endLine, 15)
  assert.equal(greet.exported, true)
  assert.match(greet.signature, /export function greet/)

  const counter = analysis.blocks.find(block => block.name === 'Counter')
  assert.ok(counter)
  assert.equal(counter.kind, 'class')
  assert.equal(counter.startLine, 17)
  assert.equal(counter.endLine, 22)
  const method = analysis.blocks.find(block => block.name === 'Counter.increment')
  assert.ok(method)
  assert.equal(method.kind, 'method')
  assert.ok(method.startLine >= counter.startLine && method.endLine <= counter.endLine)

  const comment = analysis.blocks.find(block => block.kind === 'comment')
  assert.ok(comment)
  assert.ok(comment.name.includes('trailing comment'))

  // Every block has a valid 1-based range inside the file.
  for (const block of analysis.blocks) {
    assert.ok(block.startLine >= 1, `${block.name} start`)
    assert.ok(block.endLine >= block.startLine, `${block.name} end`)
    assert.ok(block.endLine <= analysis.totalLines, `${block.name} within file`)
    assert.match(block.id, /^b\d+-\d+-/)
  }
  assert.equal(analysis.classification.kind, 'code')
  assert.ok(analysis.classification.badges.includes('core'))
  assert.ok(analysis.classification.reasons.some(reason => reason.includes('函数/类')))
})

test('glossary hits report first occurrence line and full count', () => {
  const hits = findGlossaryHits(SAMPLE.split('\n'))
  const fn = hits.find(hit => hit.term === 'function')
  assert.ok(fn)
  assert.equal(fn.zh, '函数')
  assert.equal(fn.line, 13)
  const imp = hits.find(hit => hit.term === 'import')
  assert.ok(imp)
  assert.equal(imp.line, 4)
  assert.ok(imp.count >= 2)
  const iface = hits.find(hit => hit.term === 'interface')
  assert.ok(iface)
  assert.equal(iface.line, 7)
})

test('entry, config, test, style, doc and data classification', () => {
  const entry = analyzeSource('/repo/src/index.ts', 'export function apply() {\n  return 1\n}\n')
  assert.equal(entry.classification.kind, 'entry')
  assert.deepEqual(entry.classification.badges, ['entry', 'core'])
  assert.ok(entry.classification.reasons.some(reason => reason.includes('index')))

  assert.equal(classifyPath('/repo/tests/a.test.ts').kind, 'test')
  assert.equal(classifyPath('/repo/test/helper.ts').kind, 'test')
  assert.equal(classifyPath('/repo/package.json').kind, 'config')
  assert.equal(classifyPath('/repo/src/a.css').kind, 'style')
  assert.equal(classifyPath('/repo/README.md').kind, 'doc')
  assert.equal(classifyPath('/repo/data.json').kind, 'data')
  assert.equal(classifyPath('/repo/logo.png').kind, 'asset')
  assert.equal(detectLanguage('/repo/src/a.tsx'), 'tsx')
  assert.equal(detectLanguage('/repo/tool.py'), 'python')
})

test('python source extracts defs/classes with indentation ranges', () => {
  const source = [
    'import os',
    '',
    'def add(a, b):',
    '    return a + b',
    '',
    'class Greeter:',
    '    def hi(self):',
    "        return 'hi'",
    '',
    'def main():',
    '    print(add(1, 2))',
  ].join('\n')
  const analysis = analyzeSource('/repo/app.py', source)
  assert.equal(analysis.language, 'python')
  const add = analysis.blocks.find(block => block.name === 'add')
  assert.ok(add)
  assert.equal(add.kind, 'python-function')
  assert.equal(add.startLine, 3)
  assert.equal(add.endLine, 4)
  const greeter = analysis.blocks.find(block => block.name === 'Greeter')
  assert.ok(greeter)
  assert.equal(greeter.kind, 'python-class')
  assert.equal(greeter.startLine, 6)
  assert.equal(greeter.endLine, 8)
  const main = analysis.blocks.find(block => block.name === 'main')
  assert.ok(main)
  assert.equal(main.startLine, 10)
  assert.equal(main.endLine, 11)
  assert.ok(analysis.exports.includes('main'))
  assert.ok(analysis.blocks.some(block => block.kind === 'imports' && block.startLine === 1))
})

test('locateSelection maps selected text to the tightest block and tolerates whitespace', () => {
  const analysis = analyzeSource('/repo/src/greeter.ts', SAMPLE)
  const inside = locateSelection(analysis, 'return helper(name)')
  assert.equal(inside.startLine, 14)
  assert.equal(inside.block?.name, 'greet')
  const method = locateSelection(analysis, 'this.value += step')
  assert.equal(method.block?.name, 'Counter.increment')
  const missing = locateSelection(analysis, 'not-in-this-file-at-all')
  assert.equal(missing.occurrenceCount, 0)
  assert.ok(missing.startLine >= 1)
})

test('resolveLocalImport resolves relative specifiers and ignores packages', () => {
  const existing = new Set(['/repo/src/helper.ts', '/repo/src/lib/index.ts'])
  assert.equal(resolveLocalImport('/repo/src/index.ts', './helper', candidate => existing.has(candidate)), '/repo/src/helper.ts')
  assert.equal(resolveLocalImport('/repo/src/index.ts', './lib', candidate => existing.has(candidate)), '/repo/src/lib/index.ts')
  assert.equal(resolveLocalImport('/repo/src/index.ts', 'node:path', candidate => existing.has(candidate)), undefined)
})
