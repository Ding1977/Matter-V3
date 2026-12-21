/** Cooperative-then-forced child process termination shared by runtime adapters. */

import type { ChildProcess } from "node:child_process"

/** Whether the child has already reported an exit (not merely closed its stdio). */
export function childHasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

/** Wait up to `timeoutMs` for the child to exit; returns false while it is still running. */
export function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (childHasExited(child)) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const done = (exited: boolean): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      child.removeListener("exit", onExit)
      resolve(exited)
    }
    const onExit = (): void => { done(true) }
    timer = setTimeout(() => { done(false) }, timeoutMs)
    child.once("exit", onExit)
    if (childHasExited(child)) done(true)
  })
}

/**
 * SIGTERM a running child, wait a bounded grace period, then SIGKILL it and wait for its exit.
 * Returns only once the child has exited (or the forced signal has been delivered and observed as far as possible).
 */
export async function terminateChildProcess(child: ChildProcess, graceMs = 1_000): Promise<void> {
  if (childHasExited(child) || child.pid === undefined) return
  try { child.kill("SIGTERM") } catch {}
  if (await waitForChildExit(child, graceMs)) return
  try { child.kill("SIGKILL") } catch {}
  await waitForChildExit(child, 5_000)
}
