/**
 * Compatibility reader for stored block trees.
 *
 * `blocks_json` stores a bare `Block[]` today. This module accepts that shape
 * and a future versioned envelope `{ blocksVersion: number, blocks: Block[] }`,
 * and softens schema drift the way a rolling upgrade needs: a known block type
 * with extra fields keeps its known fields and has the unknown ones stripped,
 * an unknown block type is dropped with a diagnostic instead of failing the
 * whole document, and the same tolerance applies recursively inside container
 * children, inline content, and marks. Genuinely invalid structure (wrong field
 * type, missing required field, a leaf carrying `children`, a block smuggled
 * into inline content) still rejects.
 *
 * The writer is unchanged: `blocks_json` keeps the bare array, so a rollback to
 * strict parsing still reads every row this build wrote.
 *
 * @module @matter/blocks/compat
 */

import { z } from "zod"
import { BLOCK_TYPES, BlockArraySchema, blockSchema, type Block } from "./spec.ts"

/** Envelope version this build understands. */
export const CURRENT_BLOCKS_VERSION = 1

/** One thing the compatibility reader dropped or tolerated while reading. */
export interface BlockCompatDiagnostic {
  /** Location of the drift, rooted at `$` with array indexes and field names. */
  readonly path: string
  /** Stable machine-routable category. */
  readonly kind: "unknown-type" | "unknown-field" | "future-version"
  /** Block type that carried the drift, when the entry had one. */
  readonly blockType?: string
  /** Inline node or mark `type` that was dropped, when the drift was inline. */
  readonly inlineType?: string
  /** Field names that were stripped from a known shape. */
  readonly fields?: readonly string[]
  /** Envelope version seen when it is newer than {@link CURRENT_BLOCKS_VERSION}. */
  readonly version?: number
}

/** Result of {@link parseStoredBlocksWithReport}. */
export interface StoredBlocksResult {
  /** Valid blocks, with dropped entries removed and unknown fields stripped. */
  readonly blocks: readonly Block[]
  /** Envelope version seen; `0` for the bare-array form. */
  readonly blocksVersion: number
  /** Everything the reader tolerated or dropped, in reading order. */
  readonly diagnostics: readonly BlockCompatDiagnostic[]
}

/** Sentinel returned by a sanitizer when the entry should be dropped. */
const DROP: unique symbol = Symbol("drop")

/** Either a sanitized value or the drop sentinel. */
type Sanitized = unknown | typeof DROP

/** Sink that records one diagnostic. */
type Report = (diagnostic: BlockCompatDiagnostic) => void

/**
 * Parse a stored block tree with compatibility for schema drift.
 *
 * Accepts `Block[]` (today's shape) or `{ blocksVersion, blocks }`. A known
 * block with extra fields keeps its known fields; an unknown block type is
 * dropped and recorded; a newer `blocksVersion` is read on a best-effort basis
 * and recorded. Invalid structure still throws `ZodError`.
 *
 * @param value - untrusted value from a stored `blocks_json` column or a JSON parse.
 * @returns the parsed blocks.
 * @throws ZodError when the envelope or a block's known structure is invalid.
 * @throws Error when `value` is neither an array nor a `{ blocks }` envelope.
 */
export function parseStoredBlocks(value: unknown): readonly Block[] {
  return parseStoredBlocksWithReport(value).blocks
}

/**
 * Parse a stored block tree and report what compatibility handling changed.
 *
 * @param value - untrusted value from a stored `blocks_json` column or a JSON parse.
 * @param onDiagnostic - optional sink called once per diagnostic as it is found.
 * @returns valid blocks, the envelope version, and diagnostics.
 * @throws ZodError when the envelope or a block's known structure is invalid.
 * @throws Error when `value` is neither an array nor a `{ blocks }` envelope.
 */
export function parseStoredBlocksWithReport(
  value: unknown,
  onDiagnostic?: (diagnostic: BlockCompatDiagnostic) => void,
): StoredBlocksResult {
  const diagnostics: BlockCompatDiagnostic[] = []
  const report: Report = (diagnostic) => {
    diagnostics.push(diagnostic)
    onDiagnostic?.(diagnostic)
  }
  const envelope = readEnvelope(value)
  if (envelope.version > CURRENT_BLOCKS_VERSION) {
    report({ path: "$", kind: "future-version", version: envelope.version })
  }
  const sanitized = sanitizeBlockList(envelope.blocks, "$", report)
  const blocks = BlockArraySchema.parse(sanitized)
  return { blocks, blocksVersion: envelope.version, diagnostics }
}

/** Stored shape split into its envelope version and raw block list. */
interface Envelope {
  readonly version: number
  readonly blocks: readonly unknown[]
}

/**
 * Split a stored value into version and block list.
 * @param value - untrusted stored value.
 * @returns version (`0` for the bare array) and the untrusted block list.
 * @throws Error when the value is neither a list nor an envelope.
 */
function readEnvelope(value: unknown): Envelope {
  if (Array.isArray(value)) return { version: 0, blocks: value }
  if (isRecord(value) && Array.isArray(value["blocks"])) {
    const version = value["blocksVersion"]
    if (version === undefined) return { version: 0, blocks: value["blocks"] }
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
      throw new Error("blocksVersion must be a positive integer")
    }
    return { version, blocks: value["blocks"] }
  }
  throw new Error("stored blocks must be an array or an object with a blocks array")
}

/**
 * Sanitize one block list: keep known types (stripped of unknown fields) and
 * drop unknown types with a diagnostic.
 * @param list - untrusted entries at this level.
 * @param path - diagnostic path of this list.
 * @param report - diagnostic sink.
 * @returns entries ready for strict final validation.
 */
function sanitizeBlockList(list: readonly unknown[], path: string, report: Report): unknown[] {
  const out: unknown[] = []
  for (let index = 0; index < list.length; index += 1) {
    const entry = list[index]
    const entryPath = `${path}[${String(index)}]`
    if (!isRecord(entry) || typeof entry["type"] !== "string") {
      out.push(entry)
      continue
    }
    const type = entry["type"]
    if (!isKnownBlockType(type)) {
      report({ path: entryPath, kind: "unknown-type", blockType: type })
      continue
    }
    out.push(sanitizeBlockObject(entry, entryPath, report))
  }
  return out
}

/**
 * Strip fields a known block does not declare, then sanitize each declared
 * field (container children, inline content, marks).
 *
 * Only object keys are touched; known values keep their shape so the final
 * strict parse still rejects wrong types, missing required fields, and a leaf
 * that smuggles `children`.
 *
 * @param entry - raw block object with a known `type`.
 * @param path - diagnostic path of the block.
 * @param report - diagnostic sink.
 * @returns the block with unknown keys removed and nested values sanitized.
 */
function sanitizeBlockObject(entry: Record<string, unknown>, path: string, report: Report): Record<string, unknown> {
  const type = String(entry["type"])
  const shape = blockShapeOf(type)
  if (shape === undefined) return entry
  const out: Record<string, unknown> = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(entry)) {
    if (!(key in shape)) {
      if (key === "children") {
        // A leaf that smuggles `children` is invalid structure, not schema
        // drift: keep the key so the strict parse rejects the tree.
        out[key] = value
        continue
      }
      dropped.push(key)
      continue
    }
    out[key] = value
  }
  if (dropped.length > 0) report({ path, kind: "unknown-field", blockType: type, fields: dropped })
  for (const [key, value] of Object.entries(out)) {
    const fieldSchema = shape[key]
    if (fieldSchema === undefined) continue
    out[key] = sanitizeAgainst(fieldSchema, value, `${path}.${key}`, report)
  }
  return out
}

/**
 * Sanitize a value according to a declared field schema.
 *
 * Recurses into container `children`, inline content arrays, inline link
 * children, and mark arrays. Scalar and non-structural values pass through
 * untouched for the strict parse to validate.
 *
 * @param schema - declared field schema (opaque zod schema).
 * @param value - raw value.
 * @param path - diagnostic path.
 * @param report - diagnostic sink.
 * @returns sanitized value.
 */
function sanitizeAgainst(schema: unknown, value: unknown, path: string, report: Report): unknown {
  const current = unwrapSchema(schema)
  if (!Array.isArray(value) || !(current instanceof z.ZodArray)) return value
  const elementType = schemaTypeOf(current.element)
  if (elementType.shape === "block") return sanitizeBlockList(value, path, report)
  if (elementType.shape === "inline") return sanitizeNodeList(value, path, report, elementType.union)
  if (elementType.shape === "mark") return sanitizeNodeList(value, path, report, elementType.union)
  if (current.element instanceof z.ZodArray) {
    return value.map((item, index) => sanitizeAgainst(current.element, item, `${path}[${String(index)}]`, report))
  }
  return value
}

/**
 * Sanitize inline nodes or marks: strip unknown fields on known types, drop
 * unknown types with a diagnostic, and keep a known block type in place so the
 * strict parse rejects it as structural-in-inline rather than silently dropping
 * it.
 *
 * @param list - untrusted entries.
 * @param path - diagnostic path of the list.
 * @param report - diagnostic sink.
 * @param union - discriminated union of the allowed node shapes.
 * @returns sanitized entries without the dropped ones.
 */
function sanitizeNodeList(list: readonly unknown[], path: string, report: Report, union: z.ZodType): unknown[] {
  const out: unknown[] = []
  for (let index = 0; index < list.length; index += 1) {
    const entry = list[index]
    const entryPath = `${path}[${String(index)}]`
    const sanitized = sanitizeNode(entry, entryPath, report, union)
    if (sanitized !== DROP) out.push(sanitized)
  }
  return out
}

/**
 * Sanitize one inline node or mark.
 * @param entry - untrusted entry.
 * @param path - diagnostic path.
 * @param report - diagnostic sink.
 * @param union - discriminated union of allowed node shapes.
 * @returns sanitized entry, or {@link DROP} when the type is unknown.
 */
function sanitizeNode(entry: unknown, path: string, report: Report, union: z.ZodType): Sanitized {
  if (!isRecord(entry) || typeof entry["type"] !== "string") return entry
  const type = entry["type"]
  const shape = unionShapeOf(union, type)
  if (shape === undefined) {
    if (isKnownBlockType(type)) return entry
    report({ path, kind: "unknown-type", inlineType: type })
    return DROP
  }
  const out: Record<string, unknown> = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(entry)) {
    if (key in shape) out[key] = value
    else dropped.push(key)
  }
  if (dropped.length > 0) {
    report({ path, kind: "unknown-field", inlineType: type, fields: dropped })
  }
  for (const [key, value] of Object.entries(out)) {
    const fieldSchema = shape[key]
    if (fieldSchema === undefined) continue
    out[key] = sanitizeAgainst(fieldSchema, value, `${path}.${key}`, report)
  }
  return out
}

/** Descriptor of a discriminated union used as a recursive element. */
type ElementKind =
  | { readonly shape: "block" }
  | { readonly shape: "inline" | "mark"; readonly union: z.ZodType }
  | { readonly shape: "other" }

/**
 * Classify an array element schema: the recursive block union, the inline node
 * union, the mark union, or something else.
 *
 * The inline node schema is a `z.lazy` whose getter builds a fresh union, so
 * identity comparison cannot recognize it; classification reads the option
 * discriminants instead. Marks are checked before inline because the mark
 * `code` and inline `code` share a name.
 * @param element - element schema of an array.
 * @returns the kind descriptor.
 */
function schemaTypeOf(element: unknown): ElementKind {
  const unwrapped = unwrapSchema(element)
  if (unwrapped === blockSchema) return { shape: "block" }
  if (!(unwrapped instanceof z.ZodDiscriminatedUnion) && !(unwrapped instanceof z.ZodUnion)) {
    return { shape: "other" }
  }
  const literals = unionLiteralValues(unwrapped)
  if (literals.includes("bold") && literals.includes("italic")) return { shape: "mark", union: unwrapped }
  if (literals.includes("hardBreak") || literals.includes("mention")) return { shape: "inline", union: unwrapped }
  if (literals.some(literal => isKnownBlockType(literal))) return { shape: "block" }
  return { shape: "other" }
}

/**
 * Discriminant string literals of a union's object options.
 * @param union - discriminated union or plain union.
 * @returns the `type` literal values in option order.
 */
function unionLiteralValues(union: z.ZodType): string[] {
  if (!(union instanceof z.ZodDiscriminatedUnion) && !(union instanceof z.ZodUnion)) return []
  const values: string[] = []
  for (const option of union.options) {
    if (!(option instanceof z.ZodObject)) continue
    const shape: Record<string, unknown> = option.shape
    const literal = shape["type"]
    if (literal instanceof z.ZodLiteral && typeof literal.value === "string") values.push(literal.value)
  }
  return values
}

/**
 * Remove optional and lazy wrappers from a schema.
 * @param schema - opaque schema value.
 * @returns the innermost schema.
 */
function unwrapSchema(schema: unknown): unknown {
  let current = schema
  while (current instanceof z.ZodOptional || current instanceof z.ZodLazy) {
    current = current.unwrap()
  }
  return current
}

/**
 * Whether a string is one of the 28 declared block types.
 * @param type - candidate discriminant.
 * @returns `true` for a known block type.
 */
function isKnownBlockType(type: string): type is Block["type"] {
  return (BLOCK_TYPES as readonly string[]).includes(type)
}

/**
 * Shape of one declared block type.
 * @param type - known block type.
 * @returns the strict object's shape, or `undefined` when not found.
 */
function blockShapeOf(type: string): Record<string, unknown> | undefined {
  if (blockSchema instanceof z.ZodObject) return blockSchema.shape
  if (blockSchema instanceof z.ZodDiscriminatedUnion || blockSchema instanceof z.ZodUnion) {
    return unionShapeOf(blockSchema, type)
  }
  return undefined
}

/**
 * Shape of one union option selected by its `type` literal.
 * @param union - discriminated union (or plain union of objects).
 * @param type - discriminant value.
 * @returns the option's shape, or `undefined` when no option matches.
 */
function unionShapeOf(union: z.ZodType, type: string): Record<string, unknown> | undefined {
  if (!(union instanceof z.ZodDiscriminatedUnion) && !(union instanceof z.ZodUnion)) return undefined
  for (const option of union.options) {
    if (!(option instanceof z.ZodObject)) continue
    const shape: Record<string, unknown> = option.shape
    const literal = shape["type"]
    if (literal instanceof z.ZodLiteral && literal.value === type) return shape
  }
  return undefined
}

/**
 * Narrow an unknown value to a plain record.
 * @param value - candidate.
 * @returns `true` for a non-null, non-array object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
