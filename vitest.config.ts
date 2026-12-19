import { defineConfig } from 'vitest/config'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['scripts/**/*.spec.ts', 'packages/**/*.spec.ts', 'packages/**/*.spec.tsx'],
    environment: 'node',
  },
})
