/**
 * Request images for agent upstreams.
 *
 * A vendor request carries durable `ImageBlock` references, not bytes: the
 * attachment service owns the stored object and produces the exact encoded
 * version a route may send. This module turns those references into data URLs
 * and projects content blocks into multimodal parts, so each vendor package
 * only decides where the parts go on its own wire.
 *
 * A reference that cannot be read becomes visible placeholder text rather than
 * a silently dropped image: a model that answers confidently about an image it
 * never received is worse than one that says it could not open it.
 *
 * @module @matter/llm-agent/images
 */

import { longEdgeDimensions, requestImageDimensions } from "@deepseek-ai/dsh-attachment"
import type { AttachmentStore, ImageAttachmentRef, ImageRequestTarget, RequestImageAttachment } from "@deepseek-ai/dsh-attachment"
import type { AgentImagePolicy, AgentModel } from "./contract.ts"

/** Request-image pixel budget used when an upstream declares none. */
export const DEFAULT_IMAGE_PIXEL_BUDGET = 4_194_304

/** Request-image byte budget used when an upstream declares none. */
export const DEFAULT_IMAGE_MAX_BYTES = 1_048_576

/** Longest edge accepted by the vendors this package serves. */
export const DEFAULT_IMAGE_MAX_DIMENSION = 4_096

/** One OpenAI-compatible image part. */
export interface AgentImagePart {
  readonly type: "image_url"
  readonly image_url: { readonly url: string }
}

/** One text part beside images. */
export interface AgentTextPart {
  readonly type: "text"
  readonly text: string
}

/** One multimodal content part. */
export type AgentContentPart = AgentTextPart | AgentImagePart

/** Resolved request bytes keyed by attachment id. */
export type AgentImageData = ReadonlyMap<string, string>

/**
 * Compute the request target one route may use for one reference.
 *
 * The projection shrinks into the pixel budget and clamps the long edge; a
 * reference without usable intrinsic size yields `undefined` so the caller can
 * skip it out loud instead of sending a fabricated target.
 * @param ref - durable image reference.
 * @param policy - route image policy.
 * @returns the target, or `undefined` when the reference has no usable size.
 */
export function imageTargetFor(ref: ImageAttachmentRef, policy: AgentImagePolicy): ImageRequestTarget | undefined {
  if (!Number.isSafeInteger(ref.width) || ref.width <= 0) return undefined
  if (!Number.isSafeInteger(ref.height) || ref.height <= 0) return undefined
  const projected = requestImageDimensions(
    ref.width,
    ref.height,
    DEFAULT_IMAGE_PIXEL_BUDGET,
    policy.maxWidth,
    policy.maxHeight,
  )
  const dims = Math.max(projected.width, projected.height) > DEFAULT_IMAGE_MAX_DIMENSION
    ? longEdgeDimensions(ref.width, ref.height, DEFAULT_IMAGE_MAX_DIMENSION)
    : projected
  const maxBytes = Math.max(1, policy.maxBytes ?? DEFAULT_IMAGE_MAX_BYTES)
  return {
    width: dims.width,
    height: dims.height,
    maxImageBytes: maxBytes,
    imageTargetBytes: Math.min(maxBytes, Math.max(1, Math.floor(maxBytes / 2))),
  }
}

/**
 * Read every image one request references into data URLs.
 *
 * The result is keyed by attachment id and covers only references that were
 * actually readable; callers project the missing ones to placeholder text.
 * @param store - attachment service, or `undefined` when the deployment has none.
 * @param request - request whose messages are scanned.
 * @param policy - route image policy.
 * @param signal - cancellation for the reads.
 * @returns data URLs by attachment id; empty when nothing was readable.
 */
export async function readRequestImages(
  store: AttachmentStore | undefined,
  request: { readonly messages: readonly unknown[] },
  policy: AgentImagePolicy,
  signal?: AbortSignal,
): Promise<AgentImageData> {
  const out = new Map<string, string>()
  if (store === undefined) return out
  for (const ref of collectImageRefs(request.messages)) {
    if (ref.offloaded === true) continue
    const target = imageTargetFor(ref.attachment, policy)
    if (target === undefined) continue
    let version: RequestImageAttachment
    try {
      version = await store.readImageRequest(ref.attachment, target, signal)
    } catch {
      continue
    }
    out.set(String(ref.attachment.attachmentId), toDataUrl(version))
  }
  return out
}

/** One image occurrence found in a request. */
export interface CollectedImageRef {
  /** Durable reference the occurrence carries. */
  readonly attachment: ImageAttachmentRef
  /** Whether the occurrence was offloaded by the engine. */
  readonly offloaded: boolean
}

/**
 * Collect every image occurrence in one request, including tool results.
 * @param messages - request messages.
 * @returns occurrences in message order.
 */
export function collectImageRefs(messages: readonly unknown[]): readonly CollectedImageRef[] {
  const out: CollectedImageRef[] = []
  for (const message of messages) {
    const content = readContent(message)
    if (content === undefined) continue
    collectFromBlocks(content, out)
  }
  return out
}

/**
 * Whether one message carries at least one image occurrence.
 * @param message - one request message.
 * @returns whether an image block is present anywhere in its content.
 */
export function messageHasImage(message: unknown): boolean {
  const content = readContent(message)
  return content !== undefined && blocksHaveImage(content)
}

/**
 * Whether projected parts actually carry image bytes.
 *
 * A message may reference an image that could not be read; its parts then hold
 * placeholder text only. Callers use this to keep the plain-string wire shape
 * for such a message instead of sending a one-element parts array.
 * @param parts - projected parts.
 * @returns whether at least one part is an image.
 */
export function partsCarryImage(parts: readonly AgentContentPart[]): boolean {
  return parts.some((part) => part.type === "image_url")
}

/**
 * Project content blocks into multimodal parts.
 *
 * Text blocks keep their position; readable images become `image_url` parts;
 * an image that is offloaded or unreadable becomes visible placeholder text.
 * Tool-call, reasoning, and tool-change blocks carry no wire content here.
 * @param content - content blocks of one message.
 * @param imageData - data URLs by attachment id.
 * @returns parts in block order.
 */
export function contentParts(content: readonly unknown[], imageData: AgentImageData | undefined): AgentContentPart[] {
  const parts: AgentContentPart[] = []
  for (const block of content) {
    if (block === null || typeof block !== "object") continue
    const type = Reflect.get(block, "type")
    if (type === "text") {
      const text = Reflect.get(block, "text")
      if (typeof text === "string" && text !== "") parts.push({ type: "text", text })
      continue
    }
    if (type === "image") {
      parts.push(imagePartOf(block, imageData))
      continue
    }
    if (type === "file") parts.push({ type: "text", text: filePlaceholder(block) })
  }
  return parts
}

/**
 * Text-only projection of one message, used for roles that cannot carry parts.
 * @param content - content blocks of one message.
 * @returns concatenated text, with images named rather than dropped.
 */
export function textOfContent(content: readonly unknown[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== "object") continue
    const type = Reflect.get(block, "type")
    if (type === "text") {
      const text = Reflect.get(block, "text")
      if (typeof text === "string") parts.push(text)
      continue
    }
    if (type === "image") parts.push(imagePlaceholder(block))
    if (type === "file") parts.push(filePlaceholder(block))
  }
  return parts.join("")
}

/** Whether one model fact advertises image input. */
export function modelAcceptsImages(model: AgentModel | undefined): boolean {
  return model?.inputModalities?.includes("image") === true
}

/**
 * Modalities to advertise for one model, given what this channel can send.
 *
 * The engine reads `inputModalities` as "this route can carry images", not
 * "the upstream model accepts them". A channel that cannot build image parts
 * must declare `["text"]` explicitly: an absent value means unknown, and the
 * engine lets images through to be dropped downstream.
 * @param acceptsImages - whether the upstream catalog says the model sees images.
 * @param channelSendsImages - whether this adapter actually sends image parts.
 * @returns the explicit modality list.
 */
export function advertisedModalities(
  acceptsImages: boolean,
  channelSendsImages: boolean,
): readonly ["text"] | readonly ["text", "image"] {
  return acceptsImages && channelSendsImages ? ["text", "image"] : ["text"]
}

function imagePartOf(block: object, imageData: AgentImageData | undefined): AgentContentPart {
  const ref = Reflect.get(block, "attachment")
  const offloaded = Reflect.get(block, "offloaded") === true
  if (offloaded || ref === null || typeof ref !== "object") {
    return { type: "text", text: imagePlaceholder(block) }
  }
  const id = Reflect.get(ref, "attachmentId")
  const url = typeof id === "string" || typeof id === "number" ? imageData?.get(String(id)) : undefined
  if (url === undefined) return { type: "text", text: imagePlaceholder(block) }
  return { type: "image_url", image_url: { url } }
}

function imagePlaceholder(block: object): string {
  const offloaded = Reflect.get(block, "offloaded") === true
  const ref = Reflect.get(block, "attachment")
  const id = ref !== null && typeof ref === "object" ? Reflect.get(ref, "attachmentId") : undefined
  const suffix = typeof id === "string" && id !== "" ? ` ${id}` : ""
  return offloaded
    ? `[image omitted to keep the request within its size budget${suffix}]`
    : "[image omitted]"
}

function filePlaceholder(block: object): string {
  const ref = Reflect.get(block, "attachment")
  const name = ref !== null && typeof ref === "object" ? Reflect.get(ref, "name") : undefined
  return `[file: ${typeof name === "string" && name !== "" ? name : "attachment"}]`
}

function toDataUrl(version: RequestImageAttachment): string {
  return `data:${version.mediaType};base64,${Buffer.from(version.data).toString("base64")}`
}

function readContent(message: unknown): readonly unknown[] | undefined {
  if (message === null || typeof message !== "object") return undefined
  const content = Reflect.get(message, "content")
  return Array.isArray(content) ? content : undefined
}

function blocksHaveImage(blocks: readonly unknown[]): boolean {
  for (const block of blocks) {
    if (block === null || typeof block !== "object") continue
    if (Reflect.get(block, "type") === "image") return true
    const nested = Reflect.get(block, "content")
    if (Array.isArray(nested) && blocksHaveImage(nested)) return true
  }
  return false
}

function collectFromBlocks(blocks: readonly unknown[], out: CollectedImageRef[]): void {
  for (const block of blocks) {
    if (block === null || typeof block !== "object") continue
    const type = Reflect.get(block, "type")
    if (type === "image") {
      const ref = Reflect.get(block, "attachment")
      if (ref !== null && typeof ref === "object") {
        out.push({ attachment: ref as ImageAttachmentRef, offloaded: Reflect.get(block, "offloaded") === true })
      }
      continue
    }
    const nested = Reflect.get(block, "content")
    if (Array.isArray(nested)) collectFromBlocks(nested, out)
  }
}
