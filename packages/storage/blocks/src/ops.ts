/**
 * Deterministic block operations and the atomic split/merge pair.
 *
 * Every function here is pure: it returns a new tree and never mutates its
 * input. The domain layer owns the transaction, the `content_rev` bump, the
 * audit row, and the outbox row; this module only enforces block-level
 * preconditions and identity rules.
 *
 * @module @matter/blocks/ops
 */

import { BlockError } from "./errors.ts"
import { findBlock, isContainer, type Block, type RichText } from "./spec.ts"

/** One block edit. */
export type BlockOp =
  | {
    readonly type: "insert"
    readonly block: Block
    readonly parentId?: string
    readonly index: number
  }
  | {
    readonly type: "updateInline"
    readonly blockId: string
    readonly baseBlockRev: number
    readonly inline: RichText
  }
  | {
    readonly type: "delete"
    readonly blockId: string
    readonly baseBlockRev: number
  }
  | {
    readonly type: "move"
    readonly blockId: string
    readonly baseBlockRev: number
    readonly parentId?: string
    readonly index: number
  }

/** Result of {@link splitBlock}. */
export interface SplitResult {
  /** New tree; the source block keeps the text before the split point. */
  readonly blocks: readonly Block[]
  /** Id of the created sibling. */
  readonly newBlockId: string
}

/** Allocates ids for blocks created by a split. */
export type BlockIdFactory = () => string

/**
 * Apply an ordered list of block operations.
 *
 * Operations apply in array order to the tree produced by the previous one, so
 * a caller can insert then move the inserted block in the same request.
 * @param blocks - starting tree.
 * @param ops - operations in application order.
 * @returns the resulting tree.
 * @throws BlockError `block/not-found` or `conflict` when a precondition fails.
 */
export function applyBlockOps(blocks: readonly Block[], ops: readonly BlockOp[]): readonly Block[] {
  let current = blocks
  for (const op of ops) current = applyOne(current, op)
  return current
}

/**
 * Apply one operation.
 * @param blocks - tree to edit.
 * @param op - operation to apply.
 * @returns the edited tree.
 */
function applyOne(blocks: readonly Block[], op: BlockOp): readonly Block[] {
  switch (op.type) {
    case "insert":
      return insertAt(blocks, op.parentId, op.index, op.block)
    case "updateInline":
      return updateInline(blocks, op.blockId, op.baseBlockRev, op.inline)
    case "delete":
      return removeBlock(blocks, op.blockId, op.baseBlockRev)
    case "move":
      return moveBlock(blocks, op.blockId, op.baseBlockRev, op.parentId, op.index)
  }
}

/**
 * Insert a block into a sibling list.
 * @param blocks - tree to edit.
 * @param parentId - container to insert inside; omitted for the root list.
 * @param index - target position, clamped to the list length.
 * @param block - block to insert.
 * @returns the edited tree.
 */
export function insertAt(
  blocks: readonly Block[],
  parentId: string | undefined,
  index: number,
  block: Block,
): readonly Block[] {
  if (parentId === undefined) return insertIntoList(blocks, index, block)
  return mapTree(blocks, parentId, parent => {
    if (!isContainer(parent)) {
      throw new BlockError("block/not-found", `block ${parent.id} (${parent.type}) cannot hold children`)
    }
    return { ...parent, rev: parent.rev + 1, children: insertIntoList(parent.children, index, block) }
  })
}

/**
 * Replace one block's inline content after a revision check.
 * @param blocks - tree to edit.
 * @param blockId - block to update.
 * @param baseBlockRev - revision the caller read.
 * @param inline - replacement inline content.
 * @returns the edited tree.
 * @throws BlockError `conflict` when the stored revision moved on.
 */
export function updateInline(
  blocks: readonly Block[],
  blockId: string,
  baseBlockRev: number,
  inline: RichText,
): readonly Block[] {
  requireBlock(blocks, blockId)
  return mapTree(blocks, blockId, block => {
    assertRevision(block, baseBlockRev)
    if (!hasInline(block)) {
      throw new BlockError("validation/invalid-block", `block ${block.id} (${block.type}) carries no inline content`)
    }
    return { ...block, rev: block.rev + 1, inline }
  })
}

/**
 * Remove one block after a revision check. Children of a container are removed
 * with it; callers that need to keep them move them first.
 * @param blocks - tree to edit.
 * @param blockId - block to remove.
 * @param baseBlockRev - revision the caller read.
 * @returns the edited tree.
 */
export function removeBlock(
  blocks: readonly Block[],
  blockId: string,
  baseBlockRev: number,
): readonly Block[] {
  const target = requireBlock(blocks, blockId)
  assertRevision(target, baseBlockRev)
  return removeFromTree(blocks, blockId)
}

/**
 * Move one block within or across containers.
 * @param blocks - tree to edit.
 * @param blockId - block to move.
 * @param baseBlockRev - revision the caller read.
 * @param parentId - destination container; omitted for the root list.
 * @param index - destination position in the destination list.
 * @returns the edited tree.
 */
export function moveBlock(
  blocks: readonly Block[],
  blockId: string,
  baseBlockRev: number,
  parentId: string | undefined,
  index: number,
): readonly Block[] {
  const target = requireBlock(blocks, blockId)
  assertRevision(target, baseBlockRev)
  if (parentId === blockId) {
    throw new BlockError("validation/invalid-block", `block ${blockId} cannot be moved into itself`)
  }
  if (parentId !== undefined && findBlock(descendants(target), parentId) !== undefined) {
    throw new BlockError("validation/invalid-block", `block ${blockId} cannot be moved into its own descendant`)
  }
  const without = removeFromTree(blocks, blockId)
  return insertAt(without, parentId, index, target)
}

/**
 * Split one text-bearing block at an inline offset.
 *
 * Enter in an editor is this operation: the source keeps the text before the
 * split point, a new sibling block of the same type receives the text after it,
 * and both revision checks happen against the single `baseBlockRev`.
 * @param blocks - tree to edit.
 * @param blockId - block to split.
 * @param at - inline node offset; clamped into the node list.
 * @param baseBlockRev - revision the caller read.
 * @param newId - id allocator for the created block.
 * @returns the edited tree and the new block id.
 */
export function splitBlock(
  blocks: readonly Block[],
  blockId: string,
  at: number,
  baseBlockRev: number,
  newId: BlockIdFactory,
): SplitResult {
  const target = requireBlock(blocks, blockId)
  assertRevision(target, baseBlockRev)
  if (!hasInline(target)) {
    throw new BlockError("validation/invalid-block", `block ${target.type} cannot be split inline`)
  }
  const inline = target.inline
  const offset = Math.min(Math.max(0, at), inline.length)
  const createdId = newId()
  const head = { ...target, rev: target.rev + 1, inline: inline.slice(0, offset) }
  const tail = { ...target, id: createdId, rev: 1, inline: inline.slice(offset) }
  const next = replaceInTree(blocks, blockId, head)
  return { blocks: insertSibling(next, blockId, tail), newBlockId: createdId }
}

/**
 * Merge two text-bearing blocks: the source's inline content is appended to the
 * target, then the source is removed.
 * @param blocks - tree to edit.
 * @param sourceId - block whose content is appended; it disappears.
 * @param targetId - block that keeps the combined content.
 * @param baseBlockRev - revision both blocks must currently carry.
 * @returns the edited tree.
 */
export function mergeBlocks(
  blocks: readonly Block[],
  sourceId: string,
  targetId: string,
  baseBlockRev: number,
): readonly Block[] {
  if (sourceId === targetId) {
    throw new BlockError("validation/ambiguous-content", `block ${sourceId} cannot be merged with itself`)
  }
  const source = requireBlock(blocks, sourceId)
  const target = requireBlock(blocks, targetId)
  assertRevision(source, baseBlockRev)
  assertRevision(target, baseBlockRev)
  if (!hasInline(source) || !hasInline(target)) {
    throw new BlockError("validation/invalid-block", "only text-bearing blocks can be merged")
  }
  const merged = replaceInTree(blocks, targetId, {
    ...target,
    rev: target.rev + 1,
    inline: [...target.inline, ...source.inline],
  })
  return removeFromTree(merged, sourceId)
}

/**
 * Whether a block carries inline content.
 * @param block - block to test.
 * @returns `true` when the block has an `inline` field.
 */
export function hasInline(block: Block): block is Extract<Block, { inline: RichText }> {
  return "inline" in block
}

/**
 * Throw when a block's revision differs from the caller's.
 * @param block - stored block.
 * @param baseBlockRev - revision the caller read.
 */
function assertRevision(block: Block, baseBlockRev: number): void {
  if (block.rev !== baseBlockRev) {
    throw new BlockError("conflict", `block ${block.id} is at rev ${String(block.rev)}, not ${String(baseBlockRev)}`, {
      cause: { blockId: block.id, rev: block.rev, baseBlockRev },
    })
  }
}

/**
 * Look up a block or fail.
 * @param blocks - tree to search.
 * @param blockId - id to find.
 * @returns the block.
 */
function requireBlock(blocks: readonly Block[], blockId: string): Block {
  const block = findBlock(blocks, blockId)
  if (block === undefined) throw new BlockError("block/not-found", `no block ${blockId}`)
  return block
}

/**
 * Insert into a sibling list at a clamped position.
 * @param list - sibling list.
 * @param index - requested position.
 * @param block - block to insert.
 * @returns the new list.
 */
function insertIntoList(list: readonly Block[], index: number, block: Block): readonly Block[] {
  const at = Math.min(Math.max(0, index), list.length)
  return [...list.slice(0, at), block, ...list.slice(at)]
}

/**
 * Insert a block immediately after a sibling.
 * @param blocks - tree to edit.
 * @param afterId - existing sibling.
 * @param block - block to insert.
 * @returns the edited tree.
 */
function insertSibling(blocks: readonly Block[], afterId: string, block: Block): readonly Block[] {
  const index = blocks.findIndex(candidate => candidate.id === afterId)
  if (index !== -1) return insertIntoList(blocks, index + 1, block)
  return blocks.map(candidate => {
    if (!isContainer(candidate)) return candidate
    return { ...candidate, children: insertSibling(candidate.children, afterId, block) }
  })
}

/**
 * Rebuild the tree, applying a mapper to one block.
 * @param blocks - tree to edit.
 * @param blockId - block to map.
 * @param map - transformation.
 * @returns the edited tree.
 */
function mapTree(blocks: readonly Block[], blockId: string, map: (block: Block) => Block): readonly Block[] {
  return blocks.map(candidate => {
    if (candidate.id === blockId) return map(candidate)
    if (!isContainer(candidate)) return candidate
    return { ...candidate, children: mapTree(candidate.children, blockId, map) }
  })
}

/**
 * Rebuild the tree, replacing one block.
 * @param blocks - tree to edit.
 * @param blockId - block to replace.
 * @param replacement - new block.
 * @returns the edited tree.
 */
function replaceInTree(blocks: readonly Block[], blockId: string, replacement: Block): readonly Block[] {
  return blocks.map(candidate => {
    if (candidate.id === blockId) return replacement
    if (!isContainer(candidate)) return candidate
    return { ...candidate, children: replaceInTree(candidate.children, blockId, replacement) }
  })
}

/**
 * Rebuild the tree without one block.
 * @param blocks - tree to edit.
 * @param blockId - block to remove.
 * @returns the edited tree.
 */
function removeFromTree(blocks: readonly Block[], blockId: string): readonly Block[] {
  return blocks
    .filter(candidate => candidate.id !== blockId)
    .map(candidate => {
      if (!isContainer(candidate)) return candidate
      return { ...candidate, children: removeFromTree(candidate.children, blockId) }
    })
}

/**
 * Collect a container's descendants as a list.
 * @param block - container.
 * @returns its children, or an empty list for a leaf.
 */
function descendants(block: Block): readonly Block[] {
  return isContainer(block) ? block.children : []
}
