/**
 * Host-side entry for `@matter/client-data`.
 *
 * The data layer runs in the browser only; the Host half contributes nothing but
 * keeps a `.` export so the package can be mounted as one bundle and so
 * `tsc -b` has a project root.
 *
 * @module @matter/client-data
 */

/** Plugin name, matching the bundle id. */
export const name = "client-data"

/** No Host-side contributions. */
export function apply(): void {}
