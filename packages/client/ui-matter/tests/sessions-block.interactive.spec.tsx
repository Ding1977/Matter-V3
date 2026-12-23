// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MatterIssueSource, SessionLinkDto } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function renderDetail(source: MatterIssueSource, issueId = "ISS-18"): Promise<void> {
  await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId={issueId} />) })
  await flush()
  await flush()
}

function sessionBlock(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-detail-block="sessions"]')
}

describe("IssueSessionsBlock in the detail page", () => {
  it("lists worker-reported sessions with provider, worker, handoff and timestamp", async () => {
    const sessions: readonly SessionLinkDto[] = [{
      sessionId: "sess-real-0001",
      role: "primary",
      provider: "codex",
      workerId: "worker-codex",
      handoffId: "HND-1",
      issueId: "ISS-18",
      createdAt: Date.UTC(2026, 11, 22, 5, 0, 0),
    }]
    const getIssueSessions = vi.fn(async () => sessions)
    await renderDetail({ ...createSampleIssueSource(), getIssueSessions })
    const block = sessionBlock()!
    expect(block.querySelector('[data-detail-block-toggle="sessions"]')?.textContent).toContain(t("detailTabSessions"))
    expect(getIssueSessions).toHaveBeenCalledWith("ISS-18")
    const row = block.querySelector<HTMLElement>('[data-issue-session="sess-real-0001"]')
    expect(row?.textContent).toContain("sess-real-0001")
    expect(row?.textContent).toContain("codex")
    expect(row?.textContent).toContain("worker-codex")
    expect(row?.textContent).toContain("HND-1")
    expect(row?.textContent).toContain("2026-12-22T05:00:00.000Z")
  })

  it("shows an empty state when no session has been linked", async () => {
    await renderDetail({ ...createSampleIssueSource(), getIssueSessions: async () => [] })
    expect(sessionBlock()?.querySelector("[data-issue-sessions-empty]")?.textContent).toContain(t("issueSessionsEmpty"))
  })

  it("is hidden when the source does not serve issue sessions", async () => {
    const source = createSampleIssueSource()
    delete source.getIssueSessions
    await renderDetail(source)
    expect(container.querySelector('[data-detail-block="sessions"]')).toBeNull()
  })
})
