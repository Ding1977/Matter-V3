// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MatterIssueSource, SetStatusRequest } from "../src/client/contract/index.ts"
import { IssueProgressBlock } from "../src/client/detail/IssueProgressBlock.tsx"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find(button => button.textContent?.trim().includes(text))
}

describe("IssueProgressBlock", () => {
  it("shows the canonical action catalog, status availability and evidence state", async () => {
    const sample = createSampleIssueSource()
    const detail = await sample.get("ISS-21")
    await act(async () => {
      root.render(<IssueProgressBlock source={sample} detail={detail} t={t} onIssueUpdated={() => undefined} />)
    })
    await flush()
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-progress-action]"))
    expect(rows.map(row => row.dataset["progressAction"])).toEqual([
      "proposal", "clarification", "design", "planning", "execution", "review", "delivery",
    ])
    const availability = Object.fromEntries(rows.map(row => [row.dataset["progressAction"], row.dataset["actionAvailable"]]))
    expect(availability).toMatchObject({
      proposal: "true", clarification: "true", design: "true", planning: "true",
      execution: "false", review: "false", delivery: "false",
    })
    expect(rows[0]?.dataset["material"]).toBe("present")
    expect(rows[3]?.dataset["material"]).toBe("missing")
    expect(buttonWithText(t("progressReopenAction"))).toBeUndefined()
    expect(container.textContent).toContain("方案设计")
  })

  it("delivers only through setStatus and surfaces the domain close-gate refusal", async () => {
    const sample = createSampleIssueSource()
    const started = await sample.setStatus!({ issueId: "ISS-21", baseRev: 1, status: "in_progress" })
    await sample.setStatus!({ issueId: "ISS-21", baseRev: started.rev, status: "in_review" })
    const detail = await sample.get("ISS-21")
    const calls: SetStatusRequest[] = []
    const source: MatterIssueSource = {
      ...sample,
      setStatus: (request) => {
        calls.push(request)
        return sample.setStatus!(request)
      },
    }
    await act(async () => {
      root.render(<IssueProgressBlock source={source} detail={detail} t={t} onIssueUpdated={() => undefined} />)
    })
    await flush()
    const delivery = buttonWithText(t("progressDeliveryAction"))
    expect(delivery).toBeTruthy()
    await act(async () => { delivery?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await flush()
    expect(calls).toEqual([{ issueId: "ISS-21", baseRev: detail.issue.rev, status: "done" }])
    expect(container.textContent).toContain("deliverable")
    expect(detail.issue.status).toBe("in_review")
  })

  it("reopens a terminal issue only after explicit confirmation", async () => {
    const sample = createSampleIssueSource()
    const detail = await sample.get("ISS-11")
    expect(detail.issue.status).toBe("done")
    const calls: SetStatusRequest[] = []
    const source: MatterIssueSource = {
      ...sample,
      setStatus: (request) => {
        calls.push(request)
        return sample.setStatus!(request)
      },
    }
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    Object.defineProperty(globalThis, "confirm", { configurable: true, writable: true, value: confirm })
    let updatedStatus = ""
    await act(async () => {
      root.render(
        <IssueProgressBlock
          source={source}
          detail={detail}
          t={t}
          onIssueUpdated={(issue) => { updatedStatus = issue.status }}
        />,
      )
    })
    await flush()
    const reopen = buttonWithText(t("progressReopenAction"))
    expect(reopen).toBeTruthy()
    await act(async () => { reopen?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await flush()
    expect(calls).toHaveLength(0)
    await act(async () => { reopen?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await flush()
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(calls).toEqual([{ issueId: "ISS-11", baseRev: detail.issue.rev, status: "backlog" }])
    expect(updatedStatus).toBe("backlog")
  })
})
