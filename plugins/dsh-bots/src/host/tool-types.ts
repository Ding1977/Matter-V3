/** Shared model tool definition shape used by the scoped Bot toolkit and preset row. */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** Tool definition with its stable model-facing name. */
export type BotToolDefinition = ToolDefinition & { readonly name: string }
