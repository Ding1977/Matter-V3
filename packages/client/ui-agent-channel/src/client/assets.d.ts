/**
 * CSS Modules are transformed by scripts/build-client-bundle.mjs into DSH
 * scoped stylesheets; TypeScript only needs the class-name mapping contract.
 *
 * @module @matter/ui-agent-channel/client/assets
 */

declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>
  export default classes
}
