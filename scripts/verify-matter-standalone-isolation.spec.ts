import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectIsolationViolations, runtimeImports } from './verify-matter-standalone-isolation.ts'

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'matter-isolation-'))
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}

describe('verify-matter-standalone-isolation', () => {
  it('ignores type-only imports when scanning runtime dependencies', () => {
    const imports = runtimeImports('a.ts', `
      import type { CordisContext } from "@deepseek-ai/cordis"
      import { type Something, value } from "@matter/storage"
      export type { X } from "@deepseek-ai/dsh-typert-protocol"
      export const answer = value
    `)
    expect(imports).toEqual(['@matter/storage'])
  })

  it('accepts a graph that only reaches Matter packages with src exports and Node builtins', () => {
    const root = fixture({
      'packages/api/matter-server/src/index.ts': `import { readFileSync } from "node:fs"\nimport { helper } from "@matter/helper/service"\nimport type { Unused } from "@deepseek-ai/cordis"\nexport const x = [readFileSync, helper] as const\n`,
      'packages/api/helper/package.json': JSON.stringify({ name: '@matter/helper', exports: { './service': { default: './src/service.ts' } } }),
      'packages/api/helper/src/service.ts': 'export function helper(): number { return 1 }\n',
    })
    try {
      expect(collectIsolationViolations(root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a runtime DSH import, an LLM package path and a non-whitelisted package', () => {
    const root = fixture({
      'packages/api/matter-server/src/index.ts': `import { Cordis } from "@deepseek-ai/cordis"\nimport { llm } from "../../../llm/helper/src/index.ts"\nimport { zod } from "zod"\nexport const x = [Cordis, llm, zod] as const\n`,
      'packages/llm/helper/src/index.ts': 'export const llm = 1\n',
    })
    try {
      const violations = collectIsolationViolations(root)
      expect(violations.join('\n')).toContain('imports DSH package @deepseek-ai/cordis')
      expect(violations.join('\n')).toContain('imports LLM package path packages/llm/helper/src/index.ts')
      expect(violations.join('\n')).toContain('imports non-whitelisted package zod')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
