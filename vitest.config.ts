import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['scripts/**/*.spec.ts', 'packages/**/*.spec.ts'],
    environment: 'node',
  },
})
