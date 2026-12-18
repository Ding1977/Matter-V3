/**
 * Test face of `@deepseek-ai/dsh-client-ui-primitives/client`.
 *
 * The published client entry is a `window.__ModuleLoader__.load(...)` bundle
 * that only the DSH browser runtime can evaluate; vitest loads the same
 * implementation from the package's source entry instead. Only the two
 * primitives Matter uses are forwarded, so the rest of the barrel's markdown
 * dependencies never enter the test module graph.
 */

export { Menu } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.tsx"
export { Input } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx"
