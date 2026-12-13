/**
 * Managed provider registry. Adding a subscription provider means adding its
 * descriptor here; the host only iterates these declarations.
 *
 * @module @matter/llm-controller/providers
 */

import { COMMANDCODE_DESCRIPTOR } from "./commandcode.ts"
import { OPENCODE_DESCRIPTOR } from "./opencode.ts"
import type { ProviderDescriptor } from "./provider-types.ts"

/** Every provider this Host generation observes and mirrors. */
export const PROVIDERS: readonly ProviderDescriptor[] = [
  OPENCODE_DESCRIPTOR,
  COMMANDCODE_DESCRIPTOR,
]
