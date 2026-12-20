import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * The official primitives client entry is a `window.__ModuleLoader__.load(...)`
 * bundle only the DSH browser runtime evaluates; a Node test importing it hits
 * `window is not defined`. Tests load the same implementation from the source
 * entry through a small face that forwards only the primitives Matter uses.
 */
const primitivesClientShim = fileURLToPath(
  new URL('./packages/client/ui-matter/tests/primitives-client.ts', import.meta.url),
)

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: [
      { find: /^@deepseek-ai\/dsh-client-ui-primitives\/client$/, replacement: primitivesClientShim },
    ],
  },
  test: {
    include: ['scripts/**/*.spec.ts', 'packages/**/*.spec.ts', 'packages/**/*.spec.tsx'],
    environment: 'node',
  },
})
