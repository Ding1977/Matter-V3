import { describe, expect, it } from "vitest"
import { redactWorkerPatText } from "./worker-pat-redact.ts"

const TOKEN = "0123456789abcdef".repeat(4)

describe("redactWorkerPatText", () => {
  it("removes a 64-hex PAT echoed by a failed security command while keeping non-secret argv", () => {
    const text = `Command failed: /usr/bin/security add-generic-password -U -a oc-air -s matter-agent-channel -w ${TOKEN} /Users/dylan/Library/Keychains/login.keychain-db\nsecurity: SecKeychainItemCreateFromContent: error`
    const redacted = redactWorkerPatText(text)
    expect(redacted).not.toContain(TOKEN)
    expect(redacted).not.toContain(TOKEN.slice(0, 32))
    expect(redacted).toContain("Command failed: /usr/bin/security add-generic-password")
    expect(redacted).toContain("-a oc-air")
    expect(redacted).toContain("[redacted]")
  })

  it("redacts bearer tokens, long hex secrets and secret-valued assignments", () => {
    const text = `Authorization: Bearer ${TOKEN} token=${TOKEN.slice(0, 32)} "secret":"${TOKEN}" PAT=${TOKEN}`
    const redacted = redactWorkerPatText(text)
    expect(redacted).not.toContain(TOKEN)
    expect(redacted).not.toContain(TOKEN.slice(0, 32))
    expect(redacted).toContain("Bearer [redacted]")
    expect(redacted).toContain("token=[redacted]")
    expect(redacted).toContain(`"secret":"[redacted]"`)
    expect(redacted).toContain("PAT=[redacted]")
    expect(redactWorkerPatText(redacted)).toBe(redacted)
  })

  it("keeps non-secret token ids, markers and ordinary diagnostics intact", () => {
    const text = "prepare failed: target PAT-new-air-oc-1 marker batchrotation-n1-air-oc-abcdef0123456789-prepared has no live PAT; oldRpc=401"
    expect(redactWorkerPatText(text)).toBe(text)
  })
})
