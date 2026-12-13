import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { TraeCredentialStore, inspectToken } from "../src/credential.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function jwt(exp: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")
  const payload = Buffer.from(JSON.stringify({ exp, user_id: "u-1" })).toString("base64url")
  return `${header}.${payload}.signature`
}

function home(files: { readonly token?: string; readonly machineId?: string; readonly deviceId?: string } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "trae-credential-"))
  dirs.push(dir)
  if (files.token !== undefined) {
    writeFileSync(join(dir, "trae-ide-token.json"), JSON.stringify(files))
  }
  return dir
}

describe("TraeCredentialStore", () => {
  it("reads a live bridge token", () => {
    const store = new TraeCredentialStore({ home: home({ token: jwt(Math.floor(Date.now() / 1000) + 3600), machineId: "m", deviceId: "d" }) })

    expect(store.load()).toEqual({ token: expect.any(String), machineId: "m", deviceId: "d" })
  })

  it("discards an expired bridge token", () => {
    const store = new TraeCredentialStore({ home: home({ token: jwt(Math.floor(Date.now() / 1000) - 10) }) })

    expect(store.load()).toBeUndefined()
  })

  it("prefers a live environment token", () => {
    const token = jwt(Math.floor(Date.now() / 1000) + 3600)
    const store = new TraeCredentialStore({
      home: home({ token: jwt(Math.floor(Date.now() / 1000) + 3600) }),
      env: { TRAE_IDE_TOKEN: token },
    })

    expect(store.load()).toEqual({ token })
  })

  it("inspects expiry without verifying the signature", () => {
    const now = Math.floor(Date.now() / 1000)
    expect(inspectToken(jwt(now + 172_800))).toMatchObject({ expired: false, daysLeft: 1 })
    expect(inspectToken(jwt(now - 1))).toMatchObject({ expired: true })
    expect(inspectToken("not-a-jwt")).toEqual({ expired: false })
  })
})
