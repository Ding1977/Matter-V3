// @vitest-environment jsdom
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IssueActivityItemDto } from "../src/client/contract/index.ts"
import { ActivityAskCard } from "../src/client/detail/activity/ActivityAskCard.tsx"
import { ActivityCommentCard } from "../src/client/detail/activity/ActivityCommentCard.tsx"
import { ActivityEventCard } from "../src/client/detail/activity/ActivityEventCard.tsx"
import { ActivityMarkdown } from "../src/client/detail/activity/ActivityMarkdown.tsx"
import { ActivityWaitCard } from "../src/client/detail/activity/ActivityWaitCard.tsx"
import { ActivityWorkerRow } from "../src/client/detail/activity/ActivityWorkerRow.tsx"
import {
  activityEntryOf,
  type ActivityViewEntry,
} from "../src/client/detail/activity/activity-view-model.ts"
import {
  ActivityUnsupportedItem,
  activityKindRendererOf,
  registerActivityKind,
} from "../src/client/detail/activity-registry.tsx"
import { createTranslator } from "../src/client/locale.ts"
import { installDomShims, triggerResizeObservers } from "./dom-env.ts"

const t = createTranslator()
const AT = Date.UTC(2026, 11, 20, 8, 0)
const NOW = AT + 5 * 60_000

function item(
  kind: string,
  payload?: Record<string, unknown> | string,
  extra: Partial<IssueActivityItemDto> = {},
): IssueActivityItemDto {
  return {
    id: `matter:activity:${kind}`,
    source: "matter",
    kind,
    eventType: kind === "event" ? "issue/created" : `${kind}/created`,
    seq: 1,
    actorId: "owner",
    at: AT,
    ...(payload === undefined
      ? {}
      : { payloadJson: typeof payload === "string" ? payload : JSON.stringify(payload) }),
    ...extra,
  }
}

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

async function render(node: ReactNode): Promise<void> {
  await act(async () => { root.render(node) })
  await flush()
}

function expectOneItemAndTime(rootNode: Element): void {
  const items = rootNode.querySelectorAll("[data-activity-item]")
  expect(items).toHaveLength(1)
  const itemRoot = items[0] as HTMLElement
  const times = itemRoot.querySelectorAll("time")
  expect(times).toHaveLength(1)
  const time = times[0] as HTMLTimeElement
  expect(time.dateTime).toBe(new Date(AT).toISOString())
  expect(time.getAttribute("title")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
}

describe("activity view model", () => {
  it("maps local events through the existing description table and keeps event anchors", () => {
    const source = item("event", { fields: { status: { from: "todo", to: "in_progress" } } }, {
      eventType: "issue/status",
      source: "matter",
    })
    const entry = activityEntryOf(source, { t })
    expect(entry).toBeDefined()
    expect(entry?.kind).toBe("event")
    expect(entry?.actor).toMatchObject({ label: t("activityActorOwner"), avatarKind: "owner" })
    expect(entry?.heading).toBe(`${t("activityActorOwner")} ${t("activityChangedStatus")}`)
    expect(entry?.tone).toBe("business")
    expect(entry?.iconKey).toBe("status")
    expect(entry?.eventType).toBe("issue/status")
    expect(entry?.source).toBe("matter")
    expect(entry?.quiet).toBe(false)
    expect(entry?.changes?.[0]).toMatchObject({
      label: t("field_status"),
      from: t("status_todo"),
      to: t("status_in_progress"),
      rawFrom: "todo",
      rawTo: "in_progress",
      kind: "status",
    })
  })

  it("falls back for unknown event types and keeps malformed event payloads harmless", async () => {
    const unknown = activityEntryOf(item("event", { secret: "never" }, { eventType: "issue/future-event" }), { t })
    expect(unknown?.kind).toBe("event")
    expect(unknown?.heading).toBe(`${t("activityActorOwner")} ${t("activityUnknown")}`)
    expect(unknown?.heading).not.toContain("future-event")
    expect(unknown?.body).toBeUndefined()
    expect(JSON.stringify(unknown)).not.toContain("never")
    const unknownItem = item("event", { secret: "never" }, { eventType: "issue/future-event" })
    const renderer = activityKindRendererOf("event")
    expect(renderer).toBeTypeOf("function")
    await render(<>{renderer?.({ item: unknownItem, t, now: NOW })}</>)
    expect(container.textContent).not.toContain("future-event")
    expect(container.textContent).not.toContain("never")
    const broken = activityEntryOf(item("event", "{broken", { eventType: "issue/created" }), { t })
    expect(broken?.kind).toBe("event")
    expect(broken?.heading).toBe(`${t("activityActorOwner")} ${t("activityCreatedIssue")}`)
    const system = activityEntryOf(item("event", undefined, { actorId: "orca" }), { t })
    expect(system).toMatchObject({
      systemLine: true,
      quiet: true,
      actor: { label: t("activityActorOrca"), avatarKind: "orca" },
    })
  })

  it("clamps old comments, never clamps the latest agent comment, and tags waiting comments", () => {
    const md = "line 1\nline 2\nline 3\nline 4\nline 5\nline 6"
    const old = activityEntryOf(item("comment", { md, commentId: "C-1" }), { t })
    expect(old).toMatchObject({ kind: "comment", clamp: true, body: md, quiet: false })
    expect(old?.tag).toBeUndefined()

    const latest = activityEntryOf(item("comment", { md, commentId: "C-2" }), { t, latestBotCommentId: "C-2" })
    expect(latest?.clamp).toBe(false)
    expect(latest?.actor.avatarKind).toBe("owner")

    const waiting = activityEntryOf(item("comment", { md: "please answer", waiting: true }), { t })
    expect(waiting).toMatchObject({ kind: "comment", clamp: false, tag: "needs-you" })
    const unanswered = activityEntryOf(item("comment", { md: "answer me", answered: false }), { t })
    expect(unanswered).toMatchObject({ clamp: false, tag: "needs-you" })
    const answered = activityEntryOf(item("comment", { md: "done", answered: true }), { t })
    expect(answered).toMatchObject({ clamp: true, quiet: true })
    expect(answered?.tag).toBeUndefined()
  })

  it("maps ask, worker and wait payloads with defaults and never guesses missing fields", () => {
    const ask = activityEntryOf(item("ask", {
      askId: "A-1",
      question: "Which path?",
      steps: [{ question: "Which path?", recommended: true, multi: false }, "Extra"],
      answeredCount: 0,
      total: 2,
      state: "waiting",
    }), { t })
    expect(ask).toMatchObject({ kind: "ask", body: "Which path?", clamp: false, tag: "needs-you", quiet: false })
    expect(ask?.ask).toMatchObject({ answeredCount: 0, total: 2, state: "waiting" })
    expect(ask?.ask?.steps).toHaveLength(2)

    const answeredAsk = activityEntryOf(item("ask", {
      question: "Which path?",
      steps: [{ question: "Which path?", answer: "A" }],
      answeredCount: 1,
      total: 1,
      state: "answered",
    }), { t })
    expect(answeredAsk).toMatchObject({ quiet: true, clamp: false })
    expect(answeredAsk?.tag).toBeUndefined()
    expect(answeredAsk?.ask?.state).toBe("answered")

    const started = activityEntryOf(item("worker-start", { workerTitle: "修复活动卡片", agent: "codex", phase: "started" }), { t })
    expect(started?.worker).toMatchObject({ title: "修复活动卡片", agent: "codex", phase: "started" })
    expect(started?.quiet).toBeUndefined()
    const finished = activityEntryOf(item("worker-finish", { workerTitle: "修复活动卡片", state: "failed", reason: "stopped" }), { t })
    expect(finished).toMatchObject({ kind: "worker-finish", quiet: true })
    expect(finished?.worker).toMatchObject({ state: "failed", reason: "stopped" })

    const wait = activityEntryOf(item("wait", { waitingBy: "林默", waitingFor: "评审回复", since: AT }, { actorName: "林默" }), { t })
    expect(wait).toMatchObject({ kind: "wait", body: "评审回复" })
    expect(wait?.wait).toEqual({ waitingBy: "林默", waitingFor: "评审回复", since: AT })
  })

  it("returns undefined for unknown kinds and malformed or incomplete payloads", () => {
    expect(activityEntryOf(item("future-kind", { secret: "x" }), { t })).toBeUndefined()
    expect(activityEntryOf(item("comment", "{broken"), { t })).toBeUndefined()
    expect(activityEntryOf(item("comment", "[1,2]"), { t })).toBeUndefined()
    expect(activityEntryOf(item("comment", { md: 42 }), { t })).toBeUndefined()
    expect(activityEntryOf(item("comment", { md: "ok", attachedFiles: ["a.txt", 7] }), { t })?.comment?.attachedFiles).toEqual(["a.txt"])
    expect(activityEntryOf(item("ask", { steps: ["no question field"] }), { t })?.body).toBe("no question field")
    expect(activityEntryOf(item("ask", { state: "open" }), { t })).toBeUndefined()
    expect(activityEntryOf(item("worker-start", { agent: "codex" }), { t })).toBeUndefined()
    expect(activityEntryOf(item("worker-finish", { workerTitle: "x" }, { payloadJson: "{bad" }), { t })).toBeUndefined()
    expect(activityEntryOf(item("wait", { waitingBy: "林默" }), { t })).toBeUndefined()
    expect(activityEntryOf(item("wait", { waitingFor: "x" }, { payloadJson: "[]" }), { t })).toBeUndefined()
  })
})

describe("activity registry", () => {
  it("registers renderers for all six built-in kinds and falls back for unsupported kinds", async () => {
    for (const kind of ["event", "comment", "ask", "worker-start", "worker-finish", "wait"]) {
      expect(activityKindRendererOf(kind), kind).toBeTypeOf("function")
    }
    const renderer = activityKindRendererOf("comment")
    const source = item("comment", { md: "hello from fixture" })
    await render(<>{renderer?.({ item: source, t, now: NOW })}</>)
    expect(container.querySelector('[data-activity-card="comment"]')).toBeTruthy()
    expect(container.textContent).toContain("hello from fixture")

    const unsupportedSource = item("comment", "{broken")
    await render(<>{renderer?.({ item: unsupportedSource, t, now: NOW })}</>)
    expect(container.textContent).toContain(t("activityUnsupportedKind"))
    expect(container.querySelector('[data-activity-item="matter:activity:comment"]')).toBeTruthy()
    expect(container.querySelector('[data-activity-kind="comment"]')).toBeTruthy()

    const dispose = registerActivityKind("custom-demo", () => <span>custom</span>)
    expect(activityKindRendererOf("custom-demo")).toBeTypeOf("function")
    dispose()
    expect(activityKindRendererOf("custom-demo")).toBeUndefined()
  })
})

describe("activity cards with fixtures", () => {
  it("renders an event card with sentence, change pills, detail and preserved anchors", async () => {
    const base = activityEntryOf(item("event", { fields: { status: { from: "todo", to: "in_progress" } } }, {
      eventType: "issue/status",
      id: "matter:activity:8",
    }), { t })
    expect(base).toBeDefined()
    const entry: ActivityViewEntry = {
      ...(base as ActivityViewEntry),
      body: t("field_status"),
      changes: [
        ...(base?.changes ?? []),
        { label: t("field_priority"), to: t("priority_p1"), rawTo: "p1", kind: "priority" },
      ],
    }
    await render(<ActivityEventCard entry={entry} t={t} now={NOW} />)
    const card = container.querySelector('[data-activity-card="event"]') as HTMLElement
    expect(card).toBeTruthy()
    expect(card.dataset["activityEvent"]).toBe("issue/status")
    expect(card.dataset["activitySource"]).toBe("matter")
    expect(card.dataset["activityIcon"]).toBe("status")
    expect(card.dataset["activityTone"]).toBe("business")
    expect(card.querySelector('[data-activity-status="in_progress"]')).toBeTruthy()
    expect(card.querySelector('[data-activity-priority="p1"]')).toBeTruthy()
    expect(card.textContent).toContain(t("activityActorOwner"))
    expect(card.textContent).toContain(t("activityChangedStatus"))
    expect(card.textContent).toContain(t("field_status"))
    expectOneItemAndTime(container)
    expect(card.querySelector("time")?.textContent).toBe(`5${t("time_minutes")}`)
  })

  it("renders a quiet event card and the reserved system single-line event", async () => {
    const base = activityEntryOf(item("event", undefined, { eventType: "issue/created", id: "matter:activity:q" }), { t }) as ActivityViewEntry
    await render(<ActivityEventCard entry={{ ...base, quiet: true }} t={t} now={NOW} />)
    expect(container.querySelector('[data-activity-card="event"] [data-quiet="true"]')).toBeTruthy()
    expectOneItemAndTime(container)

    const system: ActivityViewEntry = {
      ...base,
      itemId: "matter:activity:sys",
      key: "matter:activity:sys",
      actor: { label: "Orca", avatarKind: "orca" },
      heading: "Orca updated the item",
      systemLine: true,
      quiet: true,
    }
    await render(<ActivityEventCard entry={system} t={t} now={NOW} />)
    expect(container.querySelector("[data-activity-card]")).toBeNull()
    expect(container.querySelector("[data-activity-item]")).toBeTruthy()
    expect(container.textContent).toContain("Orca")
    expectOneItemAndTime(container)
  })

  it("renders comment cards: clamped old comment, unclamped latest comment and Needs you waiting comment", async () => {
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ lineHeight: "19px" } as CSSStyleDeclaration)
    const longMd = "line 1\nline 2\nline 3\nline 4\nline 5\nline 6"
    const oldEntry = activityEntryOf(item("comment", { md: longMd }, { id: "matter:activity:c1" }), { t }) as ActivityViewEntry
    await render(<ActivityCommentCard entry={oldEntry} t={t} now={NOW} />)
    const oldBody = container.querySelector<HTMLElement>("div[id]")
    expect(oldBody).toBeTruthy()
    Object.defineProperty(oldBody as HTMLElement, "scrollHeight", { configurable: true, get: () => 6 * 19 })
    await act(async () => { triggerResizeObservers(oldBody ?? undefined) })
    await flush()
    const oldToggle = container.querySelector<HTMLButtonElement>("[data-activity-clamp-toggle]")
    expect(oldToggle?.textContent).toContain(t("activityShowMore"))
    expect(oldToggle?.dataset["variant"]).toBe("underlined")
    expectOneItemAndTime(container)

    const latestEntry = activityEntryOf(
      item("comment", { md: longMd, commentId: "C-9" }, { id: "matter:activity:c2" }),
      { t, latestBotCommentId: "C-9" },
    ) as ActivityViewEntry
    await render(<ActivityCommentCard entry={latestEntry} t={t} now={NOW} />)
    expect(container.querySelector("[data-activity-clamp-toggle]")).toBeNull()
    expect(container.querySelector('[data-activity-card="comment"] [data-quiet]')).toBeNull()

    const waitingEntry = activityEntryOf(item("comment", { md: "Please answer", waiting: true }, { id: "matter:activity:c3" }), { t }) as ActivityViewEntry
    await render(<ActivityCommentCard entry={{ ...waitingEntry, comment: { ...waitingEntry.comment, md: "Please answer", replyTo: "Which path?", attachedFiles: ["notes.md"] } }} t={t} now={NOW} />)
    expect(container.querySelector('[data-activity-tag="needs-you"]')?.textContent).toContain(t("activityNeedsYou"))
    expect(container.querySelector("[data-activity-reply-to]")?.textContent).toContain(t("activityReplyingTo", { question: "Which path?" }))
    expect(container.querySelector("[data-activity-attachments]")?.textContent).toContain("notes.md")
    expect(container.querySelector("[data-activity-clamp-toggle]")).toBeNull()
    expectOneItemAndTime(container)
  })

  it("renders an open ask with Needs you and steps, and an answered ask folded to one summary", async () => {
    const openEntry = activityEntryOf(item("ask", {
      question: "Which path?",
      steps: [{ question: "Which path?", recommended: true }, "Extra"],
      total: 2,
      answeredCount: 0,
      state: "waiting",
    }, { id: "matter:activity:a1" }), { t }) as ActivityViewEntry
    await render(<ActivityAskCard entry={openEntry} t={t} now={NOW} />)
    expect(container.querySelector('[data-activity-tag="needs-you"]')).toBeTruthy()
    expect(container.querySelectorAll("[data-activity-ask-steps] li")).toHaveLength(2)
    expect(container.querySelector('[data-activity-ask-state="waiting"]')?.hasAttribute("hidden")).toBe(false)
    expect(container.querySelector("[data-activity-ask-summary]")).toBeNull()
    expectOneItemAndTime(container)

    const answeredEntry = activityEntryOf(item("ask", {
      question: "Which path?",
      steps: [{ question: "Which path?", answer: "A" }],
      total: 1,
      answeredCount: 1,
      state: "answered",
    }, { id: "matter:activity:a2" }), { t }) as ActivityViewEntry
    await render(<ActivityAskCard entry={answeredEntry} t={t} now={NOW} />)
    const summary = container.querySelector<HTMLButtonElement>("[data-activity-ask-summary]")
    expect(summary?.textContent).toContain(t("activityAnswered"))
    expect(summary?.textContent).toContain("Which path?")
    expect(summary?.getAttribute("aria-expanded")).toBe("false")
    const bodyId = summary?.getAttribute("aria-controls") ?? ""
    expect(document.getElementById(bodyId)?.hasAttribute("hidden")).toBe(true)
    expect(container.querySelector('[data-activity-card="ask"] [data-quiet="true"]')).toBeTruthy()
    expect(container.querySelector('[data-activity-tag="needs-you"]')).toBeNull()
    expectOneItemAndTime(container)
    await act(async () => { summary?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await flush()
    expect(container.querySelector("[data-activity-ask-summary]")).toBeNull()
    expect(document.getElementById(bodyId)?.hasAttribute("hidden")).toBe(false)
  })

  it("renders worker start row, worker finish quiet card and wait card", async () => {
    const startEntry = activityEntryOf(item("worker-start", { workerTitle: "修复活动卡片", agent: "codex" }, { id: "matter:activity:w1" }), { t }) as ActivityViewEntry
    await render(<ActivityWorkerRow entry={startEntry} t={t} now={NOW} />)
    expect(container.querySelector("[data-activity-card]")).toBeNull()
    expect(container.querySelector('[data-activity-worker="start"]')).toBeTruthy()
    expect(container.textContent).toContain(t("activityWorkerStarted"))
    expect(container.textContent).toContain("修复活动卡片")
    expect(container.querySelector('[data-agent="true"]')?.getAttribute("title")).toBe("codex")
    expectOneItemAndTime(container)

    const finishEntry = activityEntryOf(item("worker-finish", { workerTitle: "修复活动卡片", state: "failed", reason: "test failed", report: "报告" }, { id: "matter:activity:w2" }), { t }) as ActivityViewEntry
    await render(<ActivityWorkerRow entry={finishEntry} t={t} now={NOW} />)
    expect(container.querySelector('[data-activity-card="worker-finish"] [data-quiet="true"]')).toBeTruthy()
    expect(container.textContent).toContain(t("activityWorkerStopped"))
    expect(container.textContent).toContain("test failed")
    expect(container.textContent).toContain("报告")
    expectOneItemAndTime(container)

    const waitEntry = activityEntryOf(item("wait", { waitingBy: "林默", waitingFor: "评审回复", since: AT }, { id: "matter:activity:wd1", actorName: "林默" }), { t }) as ActivityViewEntry
    await render(<ActivityWaitCard entry={waitEntry} t={t} now={NOW} />)
    expect(container.querySelector('[data-activity-card="wait"]')).toBeTruthy()
    expect(container.querySelector("[data-activity-waiting-by]")?.textContent).toContain(t("activityWaitingBy", { name: "林默" }))
    expect(container.querySelector("[data-activity-wait-for]")?.textContent).toContain("评审回复")
    expect(container.querySelector("[data-activity-shimmer]")).toBeTruthy()
    expectOneItemAndTime(container)
  })

  it("renders the shared Markdown subset with emphasis, inline code, lists and fences", async () => {
    const md = "# Title\n\nSome **bold** and `code` and *em*.\n\n- one\n- two\n\n```\nconst x = 1\n```"
    await render(<ActivityMarkdown text={md} />)
    expect(container.querySelector("h4")?.textContent).toContain("Title")
    expect(container.querySelector("strong")?.textContent).toBe("bold")
    expect(container.querySelector("code")?.textContent).toBe("code")
    expect(container.querySelector("em")?.textContent).toBe("em")
    expect(container.querySelectorAll("ul li")).toHaveLength(2)
    expect(container.querySelector("pre")?.textContent).toContain("const x = 1")
  })

  it("renders the unsupported fallback with item and kind anchors", async () => {
    await render(<ActivityUnsupportedItem item={item("future-kind", { secret: "x" }, { id: "matter:activity:u1" })} t={t} />)
    expect(container.querySelector('[data-activity-item="matter:activity:u1"][data-activity-kind="future-kind"]')?.textContent).toBe(t("activityUnsupportedKind"))
  })
})

describe("activity directory static constraints", () => {
  const dir = join(import.meta.dirname, "..", "src", "client", "detail", "activity")

  function filesOf(): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry)
      return statSync(path).isDirectory() ? filesOf() : [path]
    })
  }

  it("contains no Orca dependencies, aliases, Tailwind utilities, token definitions or hardcoded colors", () => {
    const files = filesOf()
    expect(files.length).toBeGreaterThan(5)
    const offenders: string[] = []
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const name = file.slice(dir.length + 1)
      const forbidden = [
        /@\//,
        /zustand/,
        /src\/(?:renderer|shared)\//,
        /@matter\/ui-activity/,
        /@deepseek-ai\//,
      ]
      for (const pattern of forbidden) {
        if (pattern.test(text)) offenders.push(`${name}: ${String(pattern)}`)
      }
      if (/\.tsx$/.test(file)) {
        if (/className=["']/.test(text)) offenders.push(`${name}: static className string`)
        if (/\b(?:bg|text|flex|grid|rounded|px|py|gap|mt|mb)-\[/.test(text)) offenders.push(`${name}: tailwind utility`)
      }
      if (/\.css$/.test(file)) {
        if (/(?:^|[;{]\s*)--dsw-[\w-]+\s*:/m.test(text)) offenders.push(`${name}: --dsw-* definition`)
        if (/#[0-9a-fA-F]{3,8}\b|\brgba?\(/.test(text)) offenders.push(`${name}: raw color`)
        if (/\b57px\b/.test(text)) offenders.push(`${name}: hardcoded clamp height`)
      }
    }
    expect(offenders).toEqual([])
    const css = readFileSync(join(dir, "activity.module.css"), "utf8")
    expect(css).toContain("calc(var(--activity-line-height) * 3)")
    expect(css).toContain("@container matter-activity (max-width: 320px)")
    expect(css).toContain("@media (prefers-reduced-motion: reduce)")
  })
})
