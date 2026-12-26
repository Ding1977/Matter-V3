// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ActivityCommentComposer } from "../src/client/detail/activity/ActivityCommentComposer.tsx"
import { createTranslator } from "../src/client/locale.ts"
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

async function pressEnter(element: HTMLTextAreaElement, options: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }))
  })
  await flush()
}

async function clickSend(): Promise<void> {
  const button = container.querySelector<HTMLButtonElement>("[data-activity-composer-send]")
  expect(button).toBeTruthy()
  await act(async () => { button?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  await flush()
}

async function render(onSubmit: (md: string) => Promise<void>, disabled?: boolean): Promise<HTMLTextAreaElement> {
  await act(async () => {
    root.render(<ActivityCommentComposer t={t} onSubmit={onSubmit} {...(disabled === undefined ? {} : { disabled })} />)
  })
  await flush()
  const input = container.querySelector<HTMLTextAreaElement>("[data-activity-composer-input]")
  expect(input).toBeTruthy()
  return input as HTMLTextAreaElement
}

describe("ActivityCommentComposer", () => {
  it("renders the composer anchors, placeholder and hint", async () => {
    const input = await render(() => Promise.resolve())
    expect(container.querySelector("[data-activity-composer]")).toBeTruthy()
    expect(container.querySelector("[data-activity-composer-send]")?.textContent).toBe(t("activityCommentSend"))
    expect(input.getAttribute("aria-label")).toBe(t("activityCommentPlaceholder"))
    expect(input.getAttribute("placeholder")).toBe(t("activityCommentPlaceholder"))
    expect(container.textContent).toContain(t("activityCommentHint"))
  })

  it("sends on Enter, trims the body and clears the text on success", async () => {
    const submitted: string[] = []
    const input = await render((md) => {
      submitted.push(md)
      return Promise.resolve()
    })
    await typeInto(input, "  你好  ")
    await pressEnter(input)
    expect(submitted).toEqual(["你好"])
    expect(input.value).toBe("")
  })

  it("inserts a newline on Shift+Enter without sending", async () => {
    const submitted: string[] = []
    const input = await render((md) => {
      submitted.push(md)
      return Promise.resolve()
    })
    await typeInto(input, "第一行")
    await pressEnter(input, { shiftKey: true })
    expect(submitted).toEqual([])
    expect(input.value).toBe("第一行")
  })

  it("does not send while an IME composition is active", async () => {
    const submitted: string[] = []
    const input = await render((md) => {
      submitted.push(md)
      return Promise.resolve()
    })
    await typeInto(input, "zhong")
    await act(async () => { input.dispatchEvent(new Event("compositionstart", { bubbles: true })) })
    await pressEnter(input)
    expect(submitted).toEqual([])
    await act(async () => { input.dispatchEvent(new Event("compositionend", { bubbles: true })) })
    await pressEnter(input)
    expect(submitted).toEqual(["zhong"])

    // keyCode 229 is the Safari IME signal even after compositionend fired.
    await typeInto(input, " 다시")
    await act(async () => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      Object.defineProperty(event, "keyCode", { value: 229 })
      input.dispatchEvent(event)
    })
    await flush()
    expect(submitted).toEqual(["zhong"])
  })

  it("ignores blank input for both Enter and the send button", async () => {
    const submitted: string[] = []
    const input = await render((md) => {
      submitted.push(md)
      return Promise.resolve()
    })
    await typeInto(input, "   \n ")
    await pressEnter(input)
    await clickSend()
    expect(submitted).toEqual([])
  })

  it("disables input and button while sending and shows the sending label", async () => {
    let resolveSubmit: (() => void) | undefined
    const input = await render(() => new Promise<void>((resolve) => { resolveSubmit = resolve }))
    await typeInto(input, "发送中")
    await pressEnter(input)
    const button = container.querySelector<HTMLButtonElement>("[data-activity-composer-send]")
    expect(button?.disabled).toBe(true)
    expect(input.disabled).toBe(true)
    expect(button?.textContent).toBe(t("activityCommentSending"))
    await act(async () => { resolveSubmit?.() })
    await flush()
    expect(button?.disabled).toBe(false)
    expect(input.disabled).toBe(false)
    expect(button?.textContent).toBe(t("activityCommentSend"))
    expect(input.value).toBe("")
  })

  it("keeps the text and shows the error when submit rejects, then recovers", async () => {
    let rejectSubmit: ((error: Error) => void) | undefined
    const submitted: string[] = []
    const input = await render((md) => {
      submitted.push(md)
      if (submitted.length === 1) return new Promise<void>((_resolve, reject) => { rejectSubmit = reject })
      return Promise.resolve()
    })
    await typeInto(input, "失败的评论")
    await pressEnter(input)
    await act(async () => { rejectSubmit?.(new Error("boom")) })
    await flush()
    expect(input.value).toBe("失败的评论")
    const error = container.querySelector("[data-activity-composer-error]")
    expect(error?.getAttribute("role")).toBe("alert")
    expect(error?.textContent).toBe(`${t("activityCommentFailed")}: boom`)

    await pressEnter(input)
    expect(submitted).toEqual(["失败的评论", "失败的评论"])
    expect(input.value).toBe("")
    expect(container.querySelector("[data-activity-composer-error]")).toBeNull()
  })

  it("respects the disabled prop", async () => {
    const input = await render(() => Promise.resolve(), true)
    const button = container.querySelector<HTMLButtonElement>("[data-activity-composer-send]")
    expect(input.disabled).toBe(true)
    expect(button?.disabled).toBe(true)
  })
})
