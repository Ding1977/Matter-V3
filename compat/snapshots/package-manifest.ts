import type { PackageManifest } from '../../scripts/lib/packages.ts'

/** Consumer snapshot pinned to the package manifest shape used by the gates. */
export const manifest: PackageManifest = {
  name: '@demo/snapshot',
  version: '0.0.0',
  private: true,
}
