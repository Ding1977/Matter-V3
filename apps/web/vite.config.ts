import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

/** Minimal web frontend that projects the committed provider metadata. */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  build: {
    outDir: fileURLToPath(new URL('../../dist/web', import.meta.url)),
    emptyOutDir: true,
    assetsDir: 'assets',
  },
})
