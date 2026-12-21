import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { acquireWorkerPatLock } from "./worker-pat-lock.ts"

const tempDir = (): string => mkdtempSync(join(tmpdir(), "matter-pat-lock-"))

async function waitForFile(path: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`)
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
}

describe("Worker PAT rotation lock", () => {
  it("excludes a concurrent holder with a bounded timeout and releases ownership idempotently", async () => {
    const dir = tempDir()
    try {
      let clock = 0
      const options = { now: () => clock, sleep: async (ms: number) => { clock += ms }, pollMs: 10, timeoutMs: 50 }
      const first = await acquireWorkerPatLock(dir)
      await expect(acquireWorkerPatLock(dir, options)).rejects.toMatchObject({ name: "WorkerPatLockError", code: "ROTATION_LOCK_TIMEOUT" })
      first.release()
      first.release()
      clock = 0
      const second = await acquireWorkerPatLock(dir, options)
      second.release()
      expect(existsSync(first.path)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("reclaims a lock left by a dead owner without waiting for the stale timeout", async () => {
    const dir = tempDir()
    try {
      const lockPath = join(dir, "worker-pat-rotation.lock")
      mkdirSync(lockPath)
      writeFileSync(join(lockPath, "owner.json"), JSON.stringify({ pid: 999_999, token: "dead-owner", acquiredAt: 1 }))
      const acquired = await acquireWorkerPatLock(dir, {
        now: () => 1_000,
        timeoutMs: 100,
        pollMs: 10,
        sleep: async () => {},
        isOwnerAlive: pid => pid !== 999_999,
      })
      expect(readFileSync(join(acquired.path, "owner.json"), "utf8")).not.toContain("dead-owner")
      acquired.release()
      expect(existsSync(lockPath)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("reclaims an old lock directory whose owner file was never written", async () => {
    const dir = tempDir()
    try {
      const lockPath = join(dir, "worker-pat-rotation.lock")
      mkdirSync(lockPath)
      const acquired = await acquireWorkerPatLock(dir, {
        now: () => Date.now() + 11 * 60_000,
        timeoutMs: 100,
        pollMs: 10,
        sleep: async () => {},
      })
      expect(existsSync(join(acquired.path, "owner.json"))).toBe(true)
      acquired.release()
      expect(existsSync(lockPath)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("never steals a lock whose owner pid is still alive even when it is older than staleMs", async () => {
    const dir = tempDir()
    try {
      const lockPath = join(dir, "worker-pat-rotation.lock")
      mkdirSync(lockPath)
      const longRunningOwner = { pid: process.pid, token: "live-long-rotation", acquiredAt: 0 }
      writeFileSync(join(lockPath, "owner.json"), JSON.stringify(longRunningOwner))
      let clock = Date.now() + 24 * 60 * 60_000
      await expect(acquireWorkerPatLock(dir, {
        now: () => clock,
        sleep: async (ms: number) => { clock += ms },
        pollMs: 10,
        timeoutMs: 50,
        staleMs: 1_000,
      })).rejects.toMatchObject({ name: "WorkerPatLockError", code: "ROTATION_LOCK_TIMEOUT" })
      expect(JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8"))).toEqual(longRunningOwner)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("restores the winner's lock when two waiters race to reclaim the same stale lock", async () => {
    const dir = tempDir()
    const lockPath = join(dir, "worker-pat-rotation.lock")
    const lockModuleUrl = new URL("./worker-pat-lock.ts", import.meta.url).href
    const childSource = [
      'const fs = await import("node:fs")',
      'const path = await import("node:path")',
      'const { acquireWorkerPatLock } = await import(process.env.LOCK_MODULE)',
      'const role = process.env.LOCK_ROLE',
      'const dir = process.env.LOCK_DIR',
      'const lockPath = path.join(dir, "worker-pat-rotation.lock")',
      'const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)',
      'let barrierEntered = false',
      'const lockPromise = acquireWorkerPatLock(dir, {',
      '  timeoutMs: role === "A" ? 8000 : 500,',
      '  pollMs: 10,',
      '  isOwnerAlive: (pid) => {',
      '    if (pid === 999999) {',
      '      if (!barrierEntered) {',
      '        barrierEntered = true',
      '        fs.writeFileSync(path.join(dir, `observed-${role}`), "1")',
      '        const barrierDeadline = Date.now() + 5000',
      '        while (!(fs.existsSync(path.join(dir, "observed-A")) && fs.existsSync(path.join(dir, "observed-B")))) {',
      '          if (Date.now() > barrierDeadline) throw new Error("barrier timeout")',
      '          wait(5)',
      '        }',
      '        if (role === "B") {',
      '          const watchDeadline = Date.now() + 5000',
      '          while (Date.now() < watchDeadline) {',
      '            try {',
      '              const owner = JSON.parse(fs.readFileSync(path.join(lockPath, "owner.json"), "utf8"))',
      '              if (owner.token !== "stale-owner") break',
      '            } catch (_notYetReclaimed) {}',
      '            wait(5)',
      '          }',
      '        }',
      '      }',
      '      return false',
      '    }',
      '    try { process.kill(pid, 0); return true } catch (error) { return error.code !== "ESRCH" }',
      '  },',
      '})',
      'try {',
      '  const lock = await lockPromise',
      '  console.log(JSON.stringify({ role, acquired: true }))',
      '  if (role === "A") {',
      '    fs.writeFileSync(path.join(dir, "acquired-A"), "1")',
      '    const holdDeadline = Date.now() + 5000',
      '    while (!fs.existsSync(path.join(dir, "release")) && Date.now() < holdDeadline) wait(10)',
      '    lock.release()',
      '    console.log(JSON.stringify({ role, released: true }))',
      '  } else {',
      '    lock.release()',
      '  }',
      '} catch (error) {',
      '  console.log(JSON.stringify({ role, acquired: false, code: error?.code ?? null }))',
      '}',
    ].join("\n")
    const spawnChild = (role: "A" | "B") => {
      const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", childSource], {
        cwd: process.cwd(),
        env: { ...process.env, LOCK_DIR: dir, LOCK_ROLE: role, LOCK_MODULE: lockModuleUrl },
        stdio: ["ignore", "pipe", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      child.stdout.setEncoding("utf8")
      child.stderr.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => { stdout += chunk })
      child.stderr.on("data", (chunk: string) => { stderr += chunk })
      const done = new Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>((resolve, reject) => {
        child.once("error", reject)
        child.once("close", code => resolve({ code, stdout, stderr }))
      })
      return { child, done }
    }
    try {
      mkdirSync(lockPath)
      writeFileSync(join(lockPath, "owner.json"), JSON.stringify({ pid: 999_999, token: "stale-owner", acquiredAt: 1 }))
      const a = spawnChild("A")
      const b = spawnChild("B")
      try {
        await waitForFile(join(dir, "acquired-A"), 8_000)
        const bResult = await b.done
        expect(bResult.code, bResult.stderr).toBe(0)
        expect(bResult.stdout).toContain("ROTATION_LOCK_TIMEOUT")
        expect(bResult.stdout).not.toContain('"acquired":true')
        expect(JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")).token).not.toBe("stale-owner")
        writeFileSync(join(dir, "release"), "1")
        const aResult = await a.done
        expect(aResult.code, aResult.stderr).toBe(0)
        expect(aResult.stdout).toContain('"acquired":true')
        expect(aResult.stdout).toContain('"released":true')
        expect(existsSync(lockPath)).toBe(false)
        expect(readdirSync(dir).filter(name => name.startsWith("worker-pat-rotation.lock"))).toEqual([])
      } finally {
        writeFileSync(join(dir, "release"), "1")
        if (a.child.exitCode === null) a.child.kill("SIGKILL")
        if (b.child.exitCode === null) b.child.kill("SIGKILL")
        await Promise.allSettled([a.done, b.done])
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)
})
