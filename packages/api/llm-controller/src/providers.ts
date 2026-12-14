/**
 * Managed provider registry. Adding a subscription provider means adding its
 * descriptor here; the host only iterates these declarations.
 *
 * @module @matter/llm-controller/providers
 */

import { COMMANDCODE_DESCRIPTOR } from "./commandcode.ts"
import { MINIMAX_DESCRIPTOR } from "./minimax.ts"
import { OPENCODE_DESCRIPTOR } from "./opencode.ts"
import { ZAI_DESCRIPTOR } from "./zai.ts"
import type { ProviderDescriptor } from "./provider-types.ts"

/** Every provider this Host generation observes and mirrors. */
export const PROVIDERS: readonly ProviderDescriptor[] = [
  OPENCODE_DESCRIPTOR,
  COMMANDCODE_DESCRIPTOR,
  ZAI_DESCRIPTOR,
  MINIMAX_DESCRIPTOR,
]
