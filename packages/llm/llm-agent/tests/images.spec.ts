import { describe, expect, it } from "vitest"
import { AttachmentId } from "@deepseek-ai/dsh-attachment"
import type { AttachmentStore, ImageAttachmentRef, ImageRequestTarget, RequestImageAttachment } from "@deepseek-ai/dsh-attachment"
import { AgentAdapter } from "../src/adapter.ts"
import {
  DEFAULT_IMAGE_MAX_DIMENSION,
  advertisedModalities,
  collectImageRefs,
  contentParts,
  imageTargetFor,
  messageHasImage,
  partsCarryImage,
  readRequestImages,
  textOfContent,
} from "../src/images.ts"
import { collectChunks, createFakeAgentUpstream } from "../src/testing.ts"

const POLICY = { supportsImages: true, maxBytes: 1_048_576 }

function ref(overrides: Partial<ImageAttachmentRef> = {}): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId("sha256:aaa"),
    mediaType: "image/png",
    bytes: 3,
    width: 2,
    height: 2,
    ...overrides,
  }
}

/** Attachment store stub that answers with fixed bytes and records every request. */
function store(options: { readonly fail?: boolean } = {}): AttachmentStore & { readonly targets: ImageRequestTarget[] } {
  const targets: ImageRequestTarget[] = []
  return {
    targets,
    readImageRequest: async (attachment: ImageAttachmentRef, target: ImageRequestTarget): Promise<RequestImageAttachment> => {
      targets.push(target)
      if (options.fail === true) throw new Error("unreadable")
      return {
        variantId: `v-${attachment.attachmentId}` as RequestImageAttachment["variantId"],
        attachment,
        data: new Uint8Array([1, 2, 3]),
        mediaType: attachment.mediaType,
        bytes: 3,
        width: target.width,
        height: target.height,
        depth: "uchar",
        space: "srgb",
        hasAlpha: false,
      }
    },
  } as unknown as AttachmentStore & { readonly targets: ImageRequestTarget[] }
}

function request(messages: readonly unknown[]) {
  return { model: "fake-large", messages: messages as never }
}

describe("imageTargetFor", () => {
  it("keeps a small image and caps it to the declared byte budget", () => {
    expect(imageTargetFor(ref({ width: 100, height: 50, bytes: 10 }), POLICY)).toEqual({
      width: 100,
      height: 50,
      maxImageBytes: 1_048_576,
      imageTargetBytes: 524_288,
    })
  })

  it("shrinks an image that exceeds the pixel budget", () => {
    const target = imageTargetFor(ref({ width: 9_000, height: 3_000 }), POLICY)
    expect(target!.width * target!.height).toBeLessThanOrEqual(4_194_304)
    expect(target!.width).toBeLessThan(9_000)
  })

  it("clamps the long edge when the pixel budget alone would keep it too wide", () => {
    // A thin image stays inside the pixel budget, so only the long-edge cap can
    // bring it down.
    const target = imageTargetFor(ref({ width: 20_000, height: 100 }), POLICY)
    expect(target?.width).toBe(DEFAULT_IMAGE_MAX_DIMENSION)
    expect(target?.height).toBe(20)
  })

  it("refuses a reference without a usable intrinsic size", () => {
    expect(imageTargetFor(ref({ width: 0 }), POLICY)).toBeUndefined()
    expect(imageTargetFor(ref({ height: Number.NaN }), POLICY)).toBeUndefined()
  })
})

describe("readRequestImages", () => {
  it("reads every referenced image into a data URL", async () => {
    const attachments = store()
    const images = await readRequestImages(
      attachments,
      request([{ role: "user", content: [{ type: "image", attachment: ref() }] }]),
      POLICY,
    )

    expect([...images]).toEqual([["sha256:aaa", "data:image/png;base64,AQID"]])
    expect(attachments.targets).toHaveLength(1)
  })

  it("skips an offloaded image instead of reading it", async () => {
    const attachments = store()
    const images = await readRequestImages(
      attachments,
      request([{ role: "user", content: [{ type: "image", attachment: ref(), offloaded: true }] }]),
      POLICY,
    )

    expect(images.size).toBe(0)
    expect(attachments.targets).toHaveLength(0)
  })

  it("omits an image the store could not read", async () => {
    const images = await readRequestImages(
      store({ fail: true }),
      request([{ role: "user", content: [{ type: "image", attachment: ref() }] }]),
      POLICY,
    )

    expect(images.size).toBe(0)
  })

  it("returns nothing when the deployment mounts no attachment service", async () => {
    const images = await readRequestImages(
      undefined,
      request([{ role: "user", content: [{ type: "image", attachment: ref() }] }]),
      POLICY,
    )

    expect(images.size).toBe(0)
  })

  it("reads images nested inside tool results", async () => {
    const attachments = store()
    const images = await readRequestImages(
      attachments,
      request([{
        role: "tool",
        toolCallId: "call-1",
        content: [{ type: "tool-result", toolCallId: "call-1", content: [{ type: "image", attachment: ref() }] }],
      }]),
      POLICY,
    )

    expect(images.size).toBe(1)
  })
})

describe("content projection", () => {
  it("keeps text beside a readable image", () => {
    const parts = contentParts(
      [{ type: "text", text: "look " }, { type: "image", attachment: ref() }],
      new Map([["sha256:aaa", "data:image/png;base64,AQID"]]),
    )

    expect(parts).toEqual([
      { type: "text", text: "look " },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
    ])
    expect(partsCarryImage(parts)).toBe(true)
  })

  it("names an image that could not be read", () => {
    const parts = contentParts([{ type: "image", attachment: ref() }], new Map())

    expect(parts).toEqual([{ type: "text", text: "[image omitted]" }])
    expect(partsCarryImage(parts)).toBe(false)
  })

  it("names an offloaded image and keeps files visible as placeholders", () => {
    const parts = contentParts([
      { type: "image", attachment: ref(), offloaded: true },
      { type: "file", attachment: { attachmentId: "f", name: "spec.md", bytes: 1 } },
    ], new Map())

    expect(parts).toEqual([
      { type: "text", text: "[image omitted to keep the request within its size budget sha256:aaa]" },
      { type: "text", text: "[file: spec.md]" },
    ])
  })

  it("finds images only when a message actually carries one", () => {
    expect(messageHasImage({ role: "user", content: [{ type: "text", text: "hi" }] })).toBe(false)
    expect(messageHasImage({ role: "user", content: [{ type: "image", attachment: ref() }] })).toBe(true)
    expect(messageHasImage({ role: "tool", content: [{ type: "tool-result", content: [{ type: "image", attachment: ref() }] }] })).toBe(true)
  })

  it("collects references in message order without duplicates collapsing", () => {
    const refs = collectImageRefs([
      { role: "user", content: [{ type: "image", attachment: ref() }] },
      { role: "user", content: [{ type: "image", attachment: ref() }] },
    ])

    expect(refs).toHaveLength(2)
  })

  it("projects text-only content with images named rather than dropped", () => {
    expect(textOfContent([
      { type: "text", text: "look " },
      { type: "image", attachment: ref() },
    ])).toBe("look [image omitted]")
  })
})

describe("advertisedModalities", () => {
  it("declares image input only when both the model and the channel can carry it", () => {
    expect(advertisedModalities(true, true)).toEqual(["text", "image"])
    expect(advertisedModalities(false, true)).toEqual(["text"])
    expect(advertisedModalities(true, false)).toEqual(["text"])
  })
})

describe("AgentAdapter image dispatch", () => {
  it("reads request images and hands them to the upstream", async () => {
    const upstream = createFakeAgentUpstream({
      images: true,
      response: [{ kind: "text", index: 0, text: "seen" }, { kind: "end", reason: "stop" }],
    })
    const adapter = new AgentAdapter({
      upstream,
      provider: "fake-agent",
      attachments: store(),
    })

    await collectChunks(adapter.stream({
      provider: "fake-agent",
      ...request([{ role: "user", content: [{ type: "image", attachment: ref() }] }]),
    }))

    expect([...upstream.calls[0].images]).toEqual([["sha256:aaa", "data:image/png;base64,AQID"]])
  })

  it("skips the attachment read for a text-only upstream", async () => {
    const attachments = store()
    const upstream = createFakeAgentUpstream({
      response: [{ kind: "text", index: 0, text: "seen" }, { kind: "end", reason: "stop" }],
    })
    const adapter = new AgentAdapter({ upstream, provider: "fake-agent", attachments })

    await collectChunks(adapter.stream({
      provider: "fake-agent",
      ...request([{ role: "user", content: [{ type: "image", attachment: ref() }] }]),
    }))

    expect(attachments.targets).toHaveLength(0)
    expect(upstream.calls[0].images.size).toBe(0)
  })

  it("still streams when the upstream declares images but none are mounted", async () => {
    const upstream = createFakeAgentUpstream({
      images: true,
      response: [{ kind: "text", index: 0, text: "seen" }, { kind: "end", reason: "stop" }],
    })
    const adapter = new AgentAdapter({ upstream, provider: "fake-agent" })

    const chunks = await collectChunks(adapter.stream({
      provider: "fake-agent",
      ...request([{ role: "user", content: [{ type: "image", attachment: ref() }] }]),
    }))

    expect(chunks.some((chunk) => chunk.type === "finish")).toBe(true)
    expect(upstream.calls[0].images.size).toBe(0)
  })
})
