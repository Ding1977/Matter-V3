import { core } from '@demo/core'
import { extra } from '@demo/core/extra'

/** Demo app marker. */
export const app = core + extra

/** Dispatch a demo request through the scoped receiver. */
export function run(ctx: { dispatch(request: string): void }): void {
  ctx.dispatch('demo')
}

/** Load an optional dependency without a static import. */
export async function loadOptional(): Promise<unknown> {
  try {
    return await import('left-pad')
  } catch (_missingOptional) {
    // The optional dependency may be absent at runtime.
    return null
  }
}
