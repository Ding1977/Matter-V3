import { Context } from "@deepseek-ai/cordis"
import { describe, expect, it, vi } from "vitest"
import type { LlmAccountingController } from "@matter/llm-accounting-controller"
import type { LlmController } from "../src/controller.ts"
import { LlmAdminService } from "../src/remote.ts"

function makeService(options: {
  readonly providers?: readonly string[]
  readonly applyServing?: () => void
  readonly persistAvailability?: (provider: string) => Promise<void>
} = {}) {
  const applyServing = vi.fn(options.applyServing ?? (() => undefined))
  const persistAvailability = vi.fn(options.persistAvailability ?? (async () => undefined))
  const listProviders = vi.fn(() => (options.providers ?? []).map((provider) => ({ provider })))
  const service = new LlmAdminService(
    new Context(),
    Promise.resolve(),
    () => ({ listProviders } as unknown as LlmController),
    () => ({ applyServing } as unknown as LlmAccountingController),
    async () => undefined,
    persistAvailability,
    async () => undefined,
    () => [],
    () => ({}),
    () => undefined,
  )
  return { service, applyServing, persistAvailability, listProviders }
}

describe("LlmAdminService.applyServing", () => {
  it("recomputes one provider and mirrors its availability", async () => {
    const { service, applyServing, persistAvailability, listProviders } = makeService()
    await service.applyServing("agent-route")

    expect(applyServing).toHaveBeenCalledWith("agent-route")
    expect(persistAvailability.mock.calls).toEqual([["agent-route"]])
    expect(listProviders).not.toHaveBeenCalled()
  })

  it("recomputes every provider and mirrors each one when omitted", async () => {
    const { service, applyServing, persistAvailability, listProviders } = makeService({ providers: ["a", "b"] })
    await service.applyServing()

    expect(applyServing).toHaveBeenCalledWith(undefined)
    expect(listProviders).toHaveBeenCalledOnce()
    expect(persistAvailability.mock.calls).toEqual([["a"], ["b"]])
  })
})
