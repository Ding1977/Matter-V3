import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { QoderCredentialStore } from "../src/credential.ts"

const MACHINE = "0123456789abcdef-machine"
const ENCRYPTED = "jq0S9gSC/5Wiw9Qhq4rL1OrI0vKMkoW/IwwcZ/HWQ9ylInpdz27dUP6iX8imVW1EEaTJ0Ne5gVYVf6NsBiUE4nHDsXSYXxPbsCfyp56591s0CR2uPg3dXUFjHjdlrNJS3TUs5pjDg/MmJlzyaQrYgA=="

const dirs: string[] = []

function fixture(files: { readonly user?: string; readonly machine?: string } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "qoder-credential-"))
  dirs.push(dir)
  const auth = join(dir, ".auth")
  mkdirSync(auth)
  if (files.machine !== undefined) writeFileSync(join(auth, "machine_id"), files.machine)
  if (files.user !== undefined) writeFileSync(join(auth, "user"), files.user)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("QoderCredentialStore", () => {
  it("decrypts the CLI login record and exposes a per-call source", async () => {
    const store = new QoderCredentialStore({ configDir: fixture({ machine: MACHINE, user: ENCRYPTED }) })

    expect(store.load()).toEqual({
      userID: "u-1",
      token: "dt-test-token",
      name: "Qoder User",
      email: "q@example.test",
      machineID: MACHINE,
    })
    await expect(store.source().resolve()).resolves.toEqual({ value: "dt-test-token", accountId: "u-1" })
  })

  it("returns undefined when the record is missing", () => {
    const store = new QoderCredentialStore({ configDir: fixture({ machine: MACHINE }) })

    expect(store.load()).toBeUndefined()
  })

  it("returns undefined for a wrong machine key", () => {
    const store = new QoderCredentialStore({
      configDir: fixture({ machine: "ffffffffffffffff-other", user: ENCRYPTED }),
    })

    expect(store.load()).toBeUndefined()
  })

  it("returns undefined for a malformed ciphertext", () => {
    const store = new QoderCredentialStore({ configDir: fixture({ machine: MACHINE, user: "not-base64" }) })

    expect(store.load()).toBeUndefined()
  })
})
