import { describe, expect, it } from "vitest"
import { validateAgentCatalog, validateAgentModel, validateAgentUpstream } from "../src/validate.ts"
import { createFakeAgentUpstream } from "../src/testing.ts"
import type { AgentUpstream } from "../src/contract.ts"

describe("agent validation", () => {
  it("accepts the fake upstream", () => {
    expect(validateAgentUpstream(createFakeAgentUpstream())).toEqual([])
  })

  it("rejects an invalid retry policy and catalog capability mismatch", () => {
    const fake = createFakeAgentUpstream()
    const upstream: AgentUpstream = {
      ...fake,
      capabilities: { ...fake.capabilities, tools: false },
      retryPolicy: { mode: "normal", retryableCodes: ["AUTH"] },
      listModels: fake.listModels.bind(fake),
      stream: fake.stream.bind(fake),
      quota: fake.quota.bind(fake),
    }

    expect(validateAgentUpstream(upstream)).toContain("llm-agent:fake-agent: AUTH is not a retry choice")
    expect(validateAgentCatalog(upstream, [{
      id: "m",
      name: "M",
      toolCall: true,
    }])).toContain("llm-agent:fake-agent:catalog:m: model accepts tools but the upstream does not declare them")
  })

  it("rejects an empty catalog and duplicate model ids", () => {
    const upstream = createFakeAgentUpstream()

    expect(validateAgentCatalog(upstream, [])).toEqual(["llm-agent:fake-agent:catalog: catalog is empty"])
    expect(validateAgentCatalog(upstream, [
      { id: "m", name: "M", toolCall: true },
      { id: "m", name: "M2", toolCall: true },
    ])).toContain("llm-agent:fake-agent:catalog: duplicate model \"m\"")
  })

  it("rejects non-positive capacities and duplicate modalities", () => {
    expect(validateAgentModel({
      id: "m",
      name: "M",
      contextWindow: 0,
      maxTokens: -1,
      inputModalities: ["text", "text"],
      toolCall: false,
    }, "model")).toEqual([
      "model: contextWindow must be a positive integer",
      "model: maxTokens must be a positive integer",
      "model: duplicate input modality \"text\"",
    ])
  })
})
