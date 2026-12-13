import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverPackageTestConfigs, parseGroups } from './typecheck-packages.ts'

const dirs: string[] = []

function makeWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'matter-typecheck-packages-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('typecheck-packages', () => {
  it('discovers package test configs across arbitrary package groups', () => {
    const dir = makeWorkspace()
    for (const rel of ['packages/storage/vocab', 'packages/pm/issue', 'packages/kb/document', 'packages/llm/empty']) {
      mkdirSync(join(dir, rel), { recursive: true })
    }
    writeFileSync(join(dir, 'packages/storage/vocab/tsconfig.test.json'), '{}')
    writeFileSync(join(dir, 'packages/pm/issue/tsconfig.test.json'), '{}')
    writeFileSync(join(dir, 'packages/kb/document/tsconfig.test.json'), '{}')
    writeFileSync(join(dir, 'packages/product-classification.json'), '{}')

    expect(discoverPackageTestConfigs(dir)).toEqual([
      'packages/kb/document/tsconfig.test.json',
      'packages/pm/issue/tsconfig.test.json',
      'packages/storage/vocab/tsconfig.test.json',
    ])
    expect(discoverPackageTestConfigs(dir, ['storage', 'pm'])).toEqual([
      'packages/pm/issue/tsconfig.test.json',
      'packages/storage/vocab/tsconfig.test.json',
    ])
  })

  it('returns empty list when packages directory or matching groups have no configs', () => {
    const dir = makeWorkspace()
    expect(discoverPackageTestConfigs(dir)).toEqual([])
    mkdirSync(join(dir, 'packages/storage/vocab'), { recursive: true })
    expect(discoverPackageTestConfigs(dir, ['missing'])).toEqual([])
  })

  it('parses repeated --group flags and rejects missing group names', () => {
    expect(parseGroups(['--group', 'storage', '--group', 'pm'])).toEqual(['storage', 'pm'])
    expect(() => parseGroups(['--group'])).toThrow('--group requires a group directory name')
  })
})
