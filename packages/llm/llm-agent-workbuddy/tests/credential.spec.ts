import { describe, expect, it } from "vitest"
import { WorkBuddyCredentialStore } from "../src/credential.ts"

describe("WorkBuddyCredentialStore", () => {
  it("prefers an explicit key", async () => {
    const store = new WorkBuddyCredentialStore({ apiKey: "explicit", env: { CODEBUDDY_API_KEY: "env" } })
    await expect(store.load()).resolves.toBe("explicit")
  })

  it("uses the lazy resolver before the environment", async () => {
    const store = new WorkBuddyCredentialStore({
      resolveCredential: () => "resolved",
      env: { CODEBUDDY_API_KEY: "env" },
    })
    await expect(store.load()).resolves.toBe("resolved")
  })

  it("falls back through the documented names", async () => {
    await expect(new WorkBuddyCredentialStore({ env: { WORKBUDDY_API_KEY: "wb" } }).load()).resolves.toBe("wb")
    await expect(new WorkBuddyCredentialStore({ env: {} }).load()).resolves.toBeUndefined()
  })

  it("publishes an engine-seam source", async () => {
    const store = new WorkBuddyCredentialStore({ apiKey: "key" })
    await expect(store.source().resolve()).resolves.toEqual({ value: "key" })
  })
})
