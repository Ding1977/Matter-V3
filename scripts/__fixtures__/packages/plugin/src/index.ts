/** Demo plugin entry. */
export function apply(ctx: { effect(run: () => void): void; plugin(record: unknown): void }): void {
  const child = { apply: () => {} }
  ctx.effect(() => {})
  ctx.plugin(child)
}

/** Demo plugin name. */
export const name = 'demo-plugin'
