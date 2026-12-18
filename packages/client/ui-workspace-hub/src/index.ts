/**
 * Host entry for @matter/ui-workspace-hub.
 *
 * The package is a browser-only aggregation view. The no-op Host entry lets a
 * profile load it as one ordinary bundle, where DSH discovers its `./client`
 * module from package metadata and registers the same row's browser face.
 *
 * @module @matter/ui-workspace-hub
 */

export const name = "ui-workspace-hub"

/** No Host-side tools, services or storage. */
export function apply(): void {}
