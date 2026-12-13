import { describe, expect, it } from "vitest"
import type { ThemeRuntime } from "@deepseek-ai/dsh-client-ui-theme/client"
import type { AppearanceThemeService } from "../src/client/index.ts"

/** Compile-time check that the plugin uses the official override seam. */
type OfficialOverrideCompatible = AppearanceThemeService extends Pick<ThemeRuntime, "overrideTokens"> ? true : false
const officialOverrideCompatible: OfficialOverrideCompatible = true

describe("official theme compatibility", () => {
  it("matches the installed ThemeRuntime.overrideTokens signature", () => {
    expect(officialOverrideCompatible).toBe(true)
  })
})
