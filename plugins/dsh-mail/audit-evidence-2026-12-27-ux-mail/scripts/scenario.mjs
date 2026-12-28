/** Scenario entry; UX_PROBE=shell runs the shell DOM probe only. */
export async function run(ctx) {
  if (process.env.UX_PROBE === 'shell') {
    const { probe } = await import('./probe-shell.mjs')
    return await probe(ctx)
  }
  if (process.env.UX_PROBE === 'drafts') {
    const { run } = await import('./probe-drafts.mjs')
    return await run(ctx)
  }
  if (process.env.UX_PROBE === 'ai') {
    const { run } = await import('./probe-ai.mjs')
    return await run(ctx)
  }
  if (process.env.UX_PROBE === 'trap') {
    const { run } = await import('./probe-trap.mjs')
    return await run(ctx)
  }
  if (process.env.UX_PROBE === 'review-agent') {
    const { run } = await import('./probe-review-agent.mjs')
    return await run(ctx)
  }
  if (process.env.UX_PROBE === 'body') {
    const { run } = await import('./probe-body.mjs')
    return await run(ctx)
  }
  if (process.env.UX_PROBE === 'queue') {
    const { run } = await import('./probe-queue.mjs')
    return await run(ctx)
  }
  if (process.env.UX_PROBE === 'compose') {
    const { run } = await import('./probe-compose.mjs')
    return await run(ctx)
  }
  const { full } = await import('./scenario-full.mjs')
  return await full(ctx)
}
