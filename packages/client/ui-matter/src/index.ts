/**
 * Host-side entry for `@matter/ui-matter`.
 *
 * The plugin is pure UI: the Host half contributes nothing, but the package keeps a
 * `.` export so it can be mounted as one bundle and so `tsc -b` has a project root.
 *
 * @module @matter/ui-matter
 */

/** Plugin name, matching the bundle id. */
export const name = "ui-matter"

/**
 * No Host-side contributions yet.
 */
export function apply(): void {}
