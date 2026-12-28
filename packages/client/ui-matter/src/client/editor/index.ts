/**
 * Public editor entry for `@matter/ui-matter/editor`: the generic prose block
 * editor and its pure mapping/style helpers. This subpath has no
 * `@deepseek-ai/*` imports and no issue-domain contracts, so an independent
 * plugin can consume it directly from source.
 *
 * @module @matter/ui-matter/editor
 */

export { BlockBodyEditor, type BlockBodyEditorProps } from "./BlockBodyEditor.tsx"
export { ReadonlyHostBlocks, type ReadonlyHostBlocksProps } from "./ReadonlyHostBlocks.tsx"
export {
  getAnnotationSessionBridge,
  setAnnotationSessionBridge,
  type AnnotationDraftInput,
  type AnnotationSessionBridge,
  type AnnotationSessionResult,
} from "./annotation-session.ts"
export { bootBodyEditor, readBodyEditor } from "./editor.ts"
export { installEditorStyles } from "./editor-styles.ts"
export {
  hasBlockDrift,
  hostBlocksToOur,
  isEditableHostBlocks,
  ourBlocksToHost,
  ourBlocksToHostWithReport,
  parseHostBlocks,
  parseHostBlocksWithReport,
  unsupportedBlocksReport,
  type OurBlocksToHostResult,
  type UnsupportedBlocksReport,
} from "./host-bridge.ts"
export { blockNoteSchema } from "./mapping/schema.ts"
export type { BnBlock, BnEditor, BnPartialBlock } from "./mapping/schema.ts"
export type { OurABlock, OurRich } from "./contract/types.ts"
export type { OurMark } from "./contract/marks.ts"
