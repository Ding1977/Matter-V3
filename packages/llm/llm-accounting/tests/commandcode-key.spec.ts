import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { resolveCommandCodeKey } from "../src/commandcode-key.ts"

afterEach(() => {
  vi.unstubAllEnvs()
})

function homeWithAuthFile(apiKey: string): string {
  const home = mkdtempSync(join(tmpdir(), "dsh-commandcode-"))
  mkdirSync(join(home, ".commandcode"), { recursive: true })
  writeFileSync(join(home, ".commandcode", "auth.json"), JSON.stringify({ apiKey, userName: "tester" }))
  return home
}

describe("resolveCommandCodeKey", () => {
  it("prefers the CLI environment name", () => {
    vi.stubEnv("HOME", mkdtempSync(join(tmpdir(), "dsh-commandcode-")))
    vi.stubEnv("COMMAND_CODE_API_KEY", "cmd-env")
    vi.stubEnv("COMMANDCODE_API_KEY", "other-env")
    expect(resolveCommandCodeKey()).toBe("cmd-env")
  })

  it("falls back to the alternative environment name", () => {
    vi.stubEnv("HOME", mkdtempSync(join(tmpdir(), "dsh-commandcode-")))
    vi.stubEnv("COMMAND_CODE_API_KEY", "")
    vi.stubEnv("COMMANDCODE_API_KEY", "other-env")
    expect(resolveCommandCodeKey()).toBe("other-env")
  })

  it("reads the key the Command Code CLI stored in auth.json", () => {
    vi.stubEnv("HOME", homeWithAuthFile("stored-key"))
    vi.stubEnv("COMMAND_CODE_API_KEY", "")
    vi.stubEnv("COMMANDCODE_API_KEY", "")
    expect(resolveCommandCodeKey()).toBe("stored-key")
  })

  it("returns undefined when neither source has a key", () => {
    vi.stubEnv("HOME", mkdtempSync(join(tmpdir(), "dsh-commandcode-")))
    vi.stubEnv("COMMAND_CODE_API_KEY", "")
    vi.stubEnv("COMMANDCODE_API_KEY", "")
    expect(resolveCommandCodeKey()).toBeUndefined()
  })
})
