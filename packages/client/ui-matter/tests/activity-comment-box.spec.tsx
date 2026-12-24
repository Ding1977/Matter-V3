// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type {
  CommentDto,
  CreateCommentRequest,
  DocumentActivityPageDto,
  IssueActivityItemDto,
  IssueActivityPageDto,
  MatterIssueSource,
  ProjectActivityPageDto,
} from "../src/client/contract/index.ts"
import { IssueActivityBlock } from "../src/client/detail/IssueActivityBlock.tsx"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

function item(seq: number, eventType: string, payload?: Record<string, unknown>): IssueActivityItemDto {
  return {
    id: `matter:activity:${String(seq)}`,
    source: "matter",
    kind: "event",
    eventType,
    seq,
    actorId: "owner",
    at: Date.UTC(2026, 11, 24, 8, seq),
    ...(payload === undefined ? {} : { payloadJson: JSON.stringify(payload) }),
  }
}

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
    for (let index = 0; index < 4; index += 1) await Promise.resolve()
  })
}

async function typeInto(element: HTMLTextAreaElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

async function pressEnter(element: HTMLTextAreaElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
  })
  await flush()
}

function commentOf(request: CreateCommentRequest): CommentDto {
  return {
    id: "CMT-1", entityKind: request.entityKind, entityId: request.entityId,
    authorId: "USR-1", authorName: "Owner", md: request.md, createdAt: 1,
  }
}

describe("IssueActivityBlock comment composer", () => {
  it("shows the composer for issues and rereads activity after a comment is created", async () => {
    const sample = createSampleIssueSource()
    let reads = 0
    const requests: CreateCommentRequest[] = []
    const source: MatterIssueSource = {
      ...sample,
      getIssueActivity: (): Promise<IssueActivityPageDto> => {
        reads += 1
        return Promise.resolve({
          items: reads === 1
            ? [item(1, "issue/created")]
            : [{ ...item(2, "comment/created", { commentId: "CMT-1", md: "底部评论" }), kind: "comment" }, item(1, "issue/created")],
        })
      },
      createComment: (request) => {
        requests.push(request)
        return Promise.resolve(commentOf(request))
      },
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelector("[data-issue-activity]")).toBeTruthy()
    expect(container.querySelector("[data-activity-composer]")).toBeTruthy()
    expect(container.querySelector("[data-activity-composer-input]")).toBeTruthy()
    expect(container.querySelector("[data-activity-composer-send]")).toBeTruthy()
    const input = container.querySelector<HTMLTextAreaElement>("[data-activity-composer-input]") as HTMLTextAreaElement
    await typeInto(input, "底部评论")
    await pressEnter(input)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ entityKind: "issue", entityId: "ISS-18", md: "底部评论" })
    expect(requests[0]?.requestId).toMatch(/^comment-/)
    expect(reads).toBe(2)
    await flush()
    expect(container.querySelector('[data-activity-card="comment"]')).toBeTruthy()
    expect(container.textContent).toContain("底部评论")
  })

  it("shows the composer for project and document scopes with their entity kinds", async () => {
    const sample = createSampleIssueSource()
    const requests: CreateCommentRequest[] = []
    const base: MatterIssueSource = {
      ...sample,
      createComment: (request) => {
        requests.push(request)
        return Promise.resolve(commentOf(request))
      },
      listProjectActivity: (): Promise<ProjectActivityPageDto> => Promise.resolve({
        items: [item(1, "project/created", { title: "交付项目" })],
      }),
      getDocumentActivity: (): Promise<DocumentActivityPageDto> => Promise.resolve({
        items: [item(1, "document/created")],
      }),
    }
    await act(async () => { root.render(<IssueActivityBlock source={base} projectId="PRJ-9" t={t} />) })
    await flush()
    expect(container.querySelector('[data-activity-scope="project"]')).toBeTruthy()
    expect(container.querySelector("[data-activity-composer]")).toBeTruthy()
    const projectInput = container.querySelector<HTMLTextAreaElement>("[data-activity-composer-input]") as HTMLTextAreaElement
    await typeInto(projectInput, "项目评论")
    await pressEnter(projectInput)

    await act(async () => { root.render(<IssueActivityBlock source={base} documentId="DOC-3" t={t} />) })
    await flush()
    expect(container.querySelector("[data-document-activity]")).toBeTruthy()
    expect(container.querySelector("[data-activity-composer]")).toBeTruthy()
    const docInput = container.querySelector<HTMLTextAreaElement>("[data-activity-composer-input]") as HTMLTextAreaElement
    await typeInto(docInput, "文档评论")
    await pressEnter(docInput)

    expect(requests.map((request) => [request.entityKind, request.entityId, request.md])).toEqual([
      ["project", "PRJ-9", "项目评论"],
      ["document", "DOC-3", "文档评论"],
    ])
  })

  it("shows the composer under empty and error states", async () => {
    const sample = createSampleIssueSource()
    const source: MatterIssueSource = {
      ...sample,
      getIssueActivity: () => Promise.resolve({ items: [] }),
      createComment: (request) => Promise.resolve(commentOf(request)),
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelector('[data-activity-state="empty"]')).toBeTruthy()
    expect(container.querySelector("[data-activity-composer]")).toBeTruthy()

    const failing: MatterIssueSource = {
      ...source,
      getIssueActivity: () => Promise.reject(new Error("offline")),
    }
    await act(async () => { root.render(<IssueActivityBlock source={failing} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelector('[data-activity-state="error"]')).toBeTruthy()
    expect(container.querySelector("[data-activity-composer]")).toBeTruthy()
  })

  it("omits the composer when the source has no createComment", async () => {
    const sample = createSampleIssueSource()
    const source: MatterIssueSource = {
      ...sample,
      getIssueActivity: () => Promise.resolve({ items: [item(1, "issue/created")] }),
    }
    expect(source.createComment).toBeUndefined()
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelector("[data-activity-composer]")).toBeNull()
  })

  it("reuses the same requestId after a failed submit and rotates it after success", async () => {
    const sample = createSampleIssueSource()
    const requests: string[] = []
    let attempts = 0
    const source: MatterIssueSource = {
      ...sample,
      getIssueActivity: () => Promise.resolve({ items: [item(1, "issue/created")] }),
      createComment: (request) => {
        requests.push(request.requestId)
        attempts += 1
        if (attempts === 1) return Promise.reject(new Error("network"))
        return Promise.resolve(commentOf(request))
      },
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    const input = container.querySelector<HTMLTextAreaElement>("[data-activity-composer-input]") as HTMLTextAreaElement
    await typeInto(input, "重试评论")
    await pressEnter(input)
    expect(container.querySelector("[data-activity-composer-error]")?.textContent).toContain("network")
    expect(input.value).toBe("重试评论")
    await pressEnter(input)
    expect(requests).toHaveLength(2)
    expect(requests[0]).toBe(requests[1])
    expect(input.value).toBe("")
    await flush()
    const nextInput = container.querySelector<HTMLTextAreaElement>("[data-activity-composer-input]") as HTMLTextAreaElement
    await typeInto(nextInput, "第二条")
    await pressEnter(nextInput)
    expect(requests).toHaveLength(3)
    expect(requests[2]).not.toBe(requests[0])
  })
})
