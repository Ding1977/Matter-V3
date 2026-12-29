/**
 * BlockNote schema for the body editor: the editable prose block set
 * (paragraph, heading, lists, todo, quote, divider, code, image) plus the
 * plain-text table block, the custom callout block (inline body + tone),
 * BlockNote's built-in toggle list item (inline title + children) and the
 * custom reference blocks `issueRef` / `docRef` (no inline content, ref +
 * preview props), with the default marks and inline content. The 28-type
 * @matter/blocks tree remains the persisted truth; this schema only edits the
 * editable subset.
 */

import {
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from "@blocknote/core"
import type {
  Block,
  BlockNoteEditor,
  BlockSchemaFromSpecs,
  InlineContent,
  InlineContentSchemaFromSpecs,
  PartialBlock,
  StyleSchemaFromSpecs,
  StyledText,
} from "@blocknote/core"
import { createCalloutBlockSpec } from "../callout-block.tsx"
import { createDocRefBlockSpec, createIssueRefBlockSpec } from "../reference-block.tsx"
import { matterToggleKeyboard, renderMatterToggleFrame } from "../toggle-block.ts"

/**
 * BlockNote's built-in `toggleListItem` with Matter's frame and keyboard
 * overrides: open by default (only an explicit collapse is remembered in
 * localStorage), child count and state-aware arrow label while collapsed, and
 * Enter in the title starting a plain paragraph child instead of nesting
 * another toggle.
 */
const toggleListItemSpec: typeof defaultBlockSpecs.toggleListItem = {
  ...defaultBlockSpecs.toggleListItem,
  implementation: {
    ...defaultBlockSpecs.toggleListItem.implementation,
    experimental_keyboard: matterToggleKeyboard,
    renderFrame: renderMatterToggleFrame,
  },
}

/** Block specs exposed by the body editor (callout and the reference blocks are custom BlockNote specs; toggleListItem is built in). */
const blockSpecs = {
  paragraph: defaultBlockSpecs.paragraph,
  heading: defaultBlockSpecs.heading,
  bulletListItem: defaultBlockSpecs.bulletListItem,
  numberedListItem: defaultBlockSpecs.numberedListItem,
  checkListItem: defaultBlockSpecs.checkListItem,
  quote: defaultBlockSpecs.quote,
  divider: defaultBlockSpecs.divider,
  codeBlock: defaultBlockSpecs.codeBlock,
  image: defaultBlockSpecs.image,
  table: defaultBlockSpecs.table,
  callout: createCalloutBlockSpec(),
  toggleListItem: toggleListItemSpec,
  issueRef: createIssueRefBlockSpec(),
  docRef: createDocRefBlockSpec(),
}

/** Prose style specs exposed by the body editor. */
const proseStyleSpecs = {
  bold: defaultStyleSpecs.bold,
  italic: defaultStyleSpecs.italic,
  underline: defaultStyleSpecs.underline,
  strike: defaultStyleSpecs.strike,
  code: defaultStyleSpecs.code,
  textColor: defaultStyleSpecs.textColor,
}

/** Block schema derived from the specs registered above (includes callout, toggleListItem, issueRef and docRef). */
type BodyBlockSchema = BlockSchemaFromSpecs<typeof blockSpecs>
/** Inline content schema derived from BlockNote's default text/link specs. */
type BodyInlineContentSchema = InlineContentSchemaFromSpecs<typeof defaultInlineContentSpecs>
/** Style schema derived from the prose style specs registered above. */
type BodyStyleSchema = StyleSchemaFromSpecs<typeof proseStyleSpecs>

/** Named body schema type (stable declaration output). */
type NamedSchema = BlockNoteSchema<BodyBlockSchema, BodyInlineContentSchema, BodyStyleSchema>

/** Shared BlockNote schema for the body editor (no backgroundColor: the host has no bg mark). */
export const blockNoteSchema: NamedSchema = BlockNoteSchema.create({
  blockSpecs,
  styleSpecs: proseStyleSpecs,
}) as NamedSchema

/** A BlockNote block in the body schema. */
export type BnBlock = Block<BodyBlockSchema, BodyInlineContentSchema, BodyStyleSchema>
/** A partial BlockNote block accepted as initial content. */
export type BnPartialBlock = PartialBlock<BodyBlockSchema, BodyInlineContentSchema, BodyStyleSchema>
/** BlockNote inline content (styled text or link). */
export type BnInline = InlineContent<BodyInlineContentSchema, BodyStyleSchema>
/** BlockNote styled text. */
export type BnStyledText = StyledText<BodyStyleSchema>
/** BlockNote editor typed to the named schema. */
export type BnEditor = BlockNoteEditor<BodyBlockSchema, BodyInlineContentSchema, BodyStyleSchema>
