/**
 * Node loader hooks for the plugin's jsdom test run (`node --import tsx`).
 *
 * 1. `*.module.css` resolves to a permissive class-name proxy and plain `.css`
 *    to an empty object, so tsx can execute Client components that use CSS
 *    Modules (the real scoping/bundling is verified by the build tests).
 * 2. `@deepseek-ai/dsh-client-ui-primitives/client` resolves to the local test
 *    face `test/primitives-client.ts`, which re-exports the official source
 *    implementation (the published bundle needs the DSH browser module table).
 */
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const SHIM = fileURLToPath(new URL('./primitives-client.ts', import.meta.url))

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') {
      return { url: `file://${SHIM}`, shortCircuit: true }
    }
    if (specifier.endsWith('.module.css') || specifier.endsWith('.css')) {
      return { url: new URL(specifier, context.parentURL).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.module.css')) {
      return {
        format: 'module',
        source: 'const classes = new Proxy({}, { get: (_, key) => (typeof key === "string" ? key : undefined) }); export default classes;',
        shortCircuit: true,
      }
    }
    if (url.endsWith('.css')) {
      return { format: 'module', source: 'export default {};', shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})
