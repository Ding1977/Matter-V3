/**
 * Read-only reference lists shared by the document viewer and the work-item
 * references block. Only the rows the host sent are rendered; nothing here
 * fetches extra entities or fills in hidden ones. Each group appears only when
 * it has rows, and an all-empty projection renders nothing at all.
 *
 * Incoming rows can open the citing body in place. The citing body is read
 * from the source whenever a row is opened or refreshed, and is positioned
 * from the locators the host reports:
 * a hosted block matches by block id, a repository Markdown citation matches
 * its node's first line or, when written on a later line of a multi-line
 * node, the node whose line range contains it. Positions are node-level only;
 * when a position cannot be established the row says so and never highlights
 * a guessed node.
 *
 * @module @matter/ui-matter/client/views/ReferenceLists
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react"
import type {
  DocumentDeliverableDto,
  DocumentReferencesAvailableDto,
  IncomingReferenceDto,
  IssueLinkedDocumentDto,
  IssueReferencesAvailableDto,
  OutgoingReferenceDto,
  ProjectionNodeLocatorDto,
  UnavailableReferencesDto,
} from "@matter/references-controller/types"
import type { MatterIssueSource } from "../contract/index.ts"
import { roleLabelKey, statusLabelKey, typeLabelKey } from "../domain/index.ts"
import type { Translate } from "../locale.ts"
import { ChevronIcon, RefreshIcon } from "./icons.tsx"
import { ProjectedBody } from "./ProjectedBody.tsx"
import css from "./detail.module.css"

/** Available projections the lists can describe. */
type ReferencesDto = DocumentReferencesAvailableDto | IssueReferencesAvailableDto

/** Props of the shared reference lists. */
export interface ReferenceListsProps {
  /** Available host projection; its rows were already filtered for this reader. */
  readonly dto: ReferencesDto
  /** Source used to open a citing body on demand; omit for lists without expansion. */
  readonly source?: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Where a citation sits in the citing body, as far as node positions allow. */
export type ReferenceLocation =
  | { readonly status: "located"; readonly index: number; readonly match: "exact" | "line-range"; readonly line: number }
  | { readonly status: "unlocated"; readonly reason: "no-positions" | "not-found" }

/**
 * Locate the node a citation belongs to.
 *
 * An exact locator match wins. For repository Markdown citations written on a
 * later line of a multi-line node, the citation line falls inside the node's
 * half-open line range `[start, next start)`. Without one position per node
 * nothing is guessed.
 *
 * @param entry - citation locator and one-based source line (`0` for hosted blocks).
 * @param nodeCount - number of projected body nodes.
 * @param nodeLocators - host-reported node positions, when present.
 * @returns the located node index and match kind, or why it could not be located.
 */
export function locateReference(
  entry: { readonly locator: string; readonly line: number },
  nodeCount: number,
  nodeLocators: readonly ProjectionNodeLocatorDto[] | undefined,
): ReferenceLocation {
  if (nodeCount === 0 || nodeLocators === undefined || nodeLocators.length !== nodeCount) {
    return { status: "unlocated", reason: "no-positions" }
  }
  for (let index = 0; index < nodeLocators.length; index += 1) {
    const locator = nodeLocators[index]
    if (locator === undefined || locator.locator !== entry.locator) continue
    if (entry.line > 0 && locator.line !== entry.line) continue
    if (entry.line === 0 && locator.line !== 0) continue
    return { status: "located", index, match: "exact", line: locator.line }
  }
  if (entry.line > 0 && /^\d+$/.test(entry.locator)) {
    const starts: { readonly index: number; readonly line: number }[] = []
    for (let index = 0; index < nodeLocators.length; index += 1) {
      const locator = nodeLocators[index]
      if (locator === undefined || !/^\d+$/.test(locator.locator)) continue
      if (!Number.isInteger(locator.line) || locator.line <= 0) continue
      starts.push({ index, line: locator.line })
    }
    starts.sort((left, right) => left.line - right.line)
    for (let position = 0; position < starts.length; position += 1) {
      const current = starts[position]!
      const next = starts[position + 1]
      if (entry.line < current.line) break
      if (next === undefined || entry.line < next.line) {
        return { status: "located", index: current.index, match: "line-range", line: current.line }
      }
    }
  }
  return { status: "unlocated", reason: "not-found" }
}

/** Dictionary text for a known key, or the caller's neutral fallback. */
function labelOr(t: Translate, key: string, fallback: string): string {
  const text = t(key)
  return text === key ? fallback : text
}

/** Neutral label for an outgoing target kind, including ones this client does not know. */
function kindLabel(kind: string, t: Translate): string {
  if (kind === "document") return t("refsKindDocument")
  if (kind === "issue") return t("refsKindIssue")
  if (kind === "url") return t("refsKindUrl")
  return t("refsKindOther")
}

/** Label for an incoming source kind; a source that is not a document is a work item. */
function sourceKindLabel(kind: string, t: Translate): string {
  if (kind === "document") return t("refsKindDocument")
  if (kind === "issue") return t("refsKindIssue")
  return t("refsKindOther")
}

/** Label for how a reference was written; unknown origins never leak an internal name. */
function originLabel(origin: string, t: Translate): string {
  if (origin === "docRef") return t("refsOriginDocRef")
  if (origin === "issueRef") return t("refsOriginIssueRef")
  if (origin === "link") return t("refsOriginLink")
  return t("refsOriginOther")
}

/** Label for a failed outgoing resolution, or `null` when the target resolved. */
function resolutionLabel(status: string, t: Translate): string | null {
  if (status === "ok") return null
  if (status === "target-deleted") return t("refsTargetDeleted")
  if (status === "anchor-invalid") return t("refsAnchorInvalid")
  if (status === "source-unavailable") return t("refsTargetSourceUnavailable")
  return t("refsTargetUnavailable")
}

/** Label for a document link role, falling back to a neutral word for unknown roles. */
function roleLabel(role: string, t: Translate): string {
  return labelOr(t, roleLabelKey(role), t("roleRelated"))
}

/** Label for a work-item type, falling back to the generic work-item word. */
function issueTypeLabel(type: string, t: Translate): string {
  return labelOr(t, typeLabelKey(type), t("refsKindIssue"))
}

/** Label for a work-item workflow status, falling back to a neutral word. */
function issueStatusLabel(status: string, t: Translate): string {
  return labelOr(t, statusLabelKey(status), t("refsStatusOther"))
}

/** One-based line when the citation comes from Markdown; a hosted block says it is in the body. */
function positionLabel(entry: { readonly line: number }, t: Translate): string {
  return entry.line > 0 ? t("refsLine", { line: entry.line }) : t("refsBlock")
}

/** Whether an external target may become a link; only explicit http(s) destinations qualify. */
function externalHref(entry: OutgoingReferenceDto): string | undefined {
  if (entry.targetKind !== "url" || entry.status !== "ok") return undefined
  return /^https?:\/\//i.test(entry.targetId) ? entry.targetId : undefined
}

/** One row of the "references" group: a target the current body points at. */
function OutgoingRow({ entry, t }: { readonly entry: OutgoingReferenceDto; readonly t: Translate }): ReactNode {
  // A title is shown only when resolution succeeded; failed targets keep the
  // author's own words and the concrete failure, never a guessed title.
  const title = entry.status === "ok" && entry.targetTitle !== undefined && entry.targetTitle !== "" ? entry.targetTitle : undefined
  const status = resolutionLabel(entry.status, t)
  const primary = title ?? (entry.authorText !== "" ? entry.authorText : entry.targetId !== "" ? entry.targetId : t("refsNone"))
  const href = externalHref(entry)
  const position = positionLabel(entry, t)
  return (
    <li
      className={css.referenceItem}
      data-reference-entry="outgoing"
      data-reference-target-kind={entry.targetKind}
      data-reference-target-id={entry.targetId}
      data-reference-locator={entry.locator}
      data-reference-line={entry.line}
      data-reference-status={entry.status}
      data-reference-origin={entry.origin}
      data-reference-ordinal={entry.ordinal}
    >
      <div className={css.referenceHead}>
        <span className={css.referenceKind} data-reference-kind>{kindLabel(entry.targetKind, t)}</span>
        {href !== undefined
          ? (
            <a
              className={css.referenceTitle}
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              data-reference-target-title="true"
              data-reference-external={href}
              aria-label={t("refsOpenTarget", { title: primary })}
            >
              {primary}
            </a>
          )
          : <span className={css.referenceTitle} data-reference-target-title={title === undefined ? undefined : "true"}>{primary}</span>}
        {title !== undefined && entry.targetId !== "" ? <span className={css.referenceId}>{entry.targetId}</span> : null}
        <span className={css.referenceTag} data-reference-origin-label>{originLabel(entry.origin, t)}</span>
      </div>
      {title !== undefined && entry.authorText !== "" && entry.authorText !== title
        ? <p className={css.referenceSnippet} data-reference-author>{entry.authorText}</p>
        : null}
      {status !== null ? <span className={css.referenceStatus} data-reference-status-label>{status}</span> : null}
      {entry.snippet !== "" ? <p className={css.referenceSnippet} data-reference-snippet>{entry.snippet}</p> : null}
      <div className={css.referenceMeta}><span data-reference-position>{position}</span></div>
    </li>
  )
}

/** State of one incoming row's on-demand read of the citing body. */
type JumpState =
  | { readonly status: "collapsed" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "unsupported" }
  | { readonly status: "unavailable" }
  | { readonly status: "source-unavailable" }
  | { readonly status: "empty" }
  | { readonly status: "ready"; readonly dto: ReferencesDto; readonly location: ReferenceLocation }

/** Turn a settled read of the citing entity into a visible row state. */
function settleJump(dto: ReferencesDto | UnavailableReferencesDto, entry: IncomingReferenceDto): JumpState {
  if (dto.status === "unavailable") return { status: "unavailable" }
  if (dto.contentStatus === "source-unavailable") return { status: "source-unavailable" }
  if (dto.nodes.length === 0) return { status: "empty" }
  return { status: "ready", dto, location: locateReference(entry, dto.nodes.length, dto.nodeLocators) }
}

/** Reader-facing status line describing how the citing body was located. */
function locationHint(location: ReferenceLocation, t: Translate): string {
  if (location.status === "unlocated") return t("refsJumpUnlocated")
  if (location.match === "line-range") return t("refsJumpInNode", { line: location.line })
  return t("refsJumpLocated")
}

/** One incoming citation with an in-place, freshly read body and node-level jump. */
function IncomingReferenceRow({
  entry,
  source,
  t,
}: {
  readonly entry: IncomingReferenceDto
  readonly source?: MatterIssueSource
  readonly t: Translate
}): ReactNode {
  const [jump, setJump] = useState<JumpState>({ status: "collapsed" })
  const [nonce, setNonce] = useState(0)
  const alive = useRef(true)
  const request = useRef(0)
  const previousSource = useRef(source)
  const bodyId = useId()

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      request.current += 1
    }
  }, [])

  // A different source invalidates any read started against the previous one.
  useEffect(() => {
    if (previousSource.current === source) return
    previousSource.current = source
    request.current += 1
    setJump({ status: "collapsed" })
    setNonce(0)
  }, [source])

  const load = useCallback(async (): Promise<void> => {
    // Dispatch by the citing family only; one source never asks for the other family's body.
    const read = source === undefined
      ? undefined
      : entry.sourceKind === "document"
        ? source.getDocumentReferences?.bind(source)
        : entry.sourceKind === "issue"
          ? source.getIssueReferences?.bind(source)
          : undefined
    if (read === undefined) {
      setJump({ status: "unsupported" })
      return
    }
    const seq = ++request.current
    setJump({ status: "loading" })
    try {
      const dto: ReferencesDto | UnavailableReferencesDto = await read(entry.sourceId)
      if (!alive.current || seq !== request.current) return
      setJump(settleJump(dto, entry))
    } catch (caught: unknown) {
      if (!alive.current || seq !== request.current) return
      setJump({ status: "error", message: caught instanceof Error ? caught.message : String(caught) })
    }
  }, [source, entry])

  const expanded = jump.status !== "collapsed"
  const toggle = (): void => {
    if (expanded) {
      // Invalidate any in-flight read so a late answer cannot reopen the row.
      request.current += 1
      setJump({ status: "collapsed" })
      return
    }
    void load()
  }

  // The snippet itself jumps: it opens the citing body the first time and
  // brings the same located node back into view on every later click.
  const onSnippet = (): void => {
    if (jump.status === "ready") {
      if (jump.location.status === "located") setNonce((value) => value + 1)
      return
    }
    if (jump.status === "loading" || jump.status === "empty" || jump.status === "unsupported") return
    void load()
  }

  const ready = jump.status === "ready" ? jump : undefined
  const located = ready !== undefined && ready.location.status === "located"
  const jumpStatus = ready === undefined ? undefined : located ? "located" : "unlocated"
  const snippetText = entry.snippet !== "" ? entry.snippet : t("refsJump")

  return (
    <li
      className={css.referenceItem}
      data-reference-entry="incoming"
      data-reference-source-kind={entry.sourceKind}
      data-reference-source-id={entry.sourceId}
      data-reference-origin={entry.origin}
      data-reference-ordinal={entry.ordinal}
      data-reference-locator={entry.locator}
      data-reference-line={entry.line}
    >
      <div className={css.referenceHead}>
        <span className={css.referenceKind} data-reference-kind>{sourceKindLabel(entry.sourceKind, t)}</span>
        <span className={css.referenceTitle} data-reference-source-title>{entry.sourceTitle}</span>
        {entry.sourceId !== "" ? <span className={css.referenceId}>{entry.sourceId}</span> : null}
        <span className={css.referenceTag} data-reference-origin-label>{originLabel(entry.origin, t)}</span>
      </div>
      <div className={css.referenceMeta}><span data-reference-position>{positionLabel(entry, t)}</span></div>
      {entry.authorText !== "" ? <p className={css.referenceSnippet} data-reference-author>{entry.authorText}</p> : null}
      <button
        type="button"
        className={css.referenceSnippetButton}
        data-reference-jump
        aria-expanded={expanded}
        aria-controls={bodyId}
        title={t("refsJump")}
        onClick={onSnippet}
      >
        {snippetText}
      </button>
      <div className={css.referenceActions}>
        <button
          type="button"
          className={css.linkToggle}
          aria-expanded={expanded}
          aria-controls={bodyId}
          data-reference-incoming-toggle
          onClick={toggle}
        >
          <ChevronIcon expanded={expanded} />
          <span>{expanded ? t("refsCollapse") : t("refsExpand")}</span>
        </button>
        {ready !== undefined && located
          ? (
            <button
              type="button"
              className={css.linkRefresh}
              data-reference-refresh
              onClick={() => { void load() }}
            >
              <RefreshIcon />
              <span>{t("refresh")}</span>
            </button>
          )
          : null}
      </div>
      {expanded
        ? (
          <div
            id={bodyId}
            className={css.referenceJumpBody}
            data-reference-jump-body
            data-reference-jump-status={jumpStatus}
            data-reference-jump-match={located ? ready.location.match : undefined}
          >
            {jump.status === "loading"
              ? <p className={css.linkStatus} role="status" data-reference-jump-state="loading">{t("refsLoading")}</p>
              : null}
            {jump.status === "error"
              ? (
                <div className={css.linkError} role="alert" data-reference-jump-state="error">
                  <span>{t("refsLoadFailed")}：{jump.message}</span>
                  <button type="button" className={css.linkRetry} data-reference-retry onClick={() => { void load() }}>{t("refsRetry")}</button>
                </div>
              )
              : null}
            {jump.status === "unsupported"
              ? <p className={css.linkStatus} role="status" data-reference-jump-state="unsupported">{t("refsJumpNoSource")}</p>
              : null}
            {jump.status === "unavailable"
              ? (
                <div className={css.linkError} role="alert" data-reference-jump-state="unavailable">
                  <span>{t("projectionUnavailable")}</span>
                  <button type="button" className={css.linkRetry} data-reference-retry onClick={() => { void load() }}>{t("refsRetry")}</button>
                </div>
              )
              : null}
            {jump.status === "source-unavailable"
              ? (
                <div className={css.linkError} role="alert" data-reference-jump-state="source-unavailable">
                  <span>{t("projectionSourceUnavailable")}</span>
                  <button type="button" className={css.linkRetry} data-reference-retry onClick={() => { void load() }}>{t("refsRetry")}</button>
                </div>
              )
              : null}
            {jump.status === "empty"
              ? <p className={css.linkStatus} role="status" data-reference-jump-state="empty">{t("refsEmptySource")}</p>
              : null}
            {ready !== undefined
              ? (
                <>
                  <p
                    className={located ? css.referenceMeta : css.linkStatus}
                    data-reference-jump-hint={located ? ready.location.match : "unlocated"}
                  >
                    {locationHint(ready.location, t)}
                  </p>
                  <ProjectedBody
                    nodes={ready.dto.nodes}
                    contentStatus={ready.dto.contentStatus}
                    t={t}
                    nodeLocators={ready.dto.nodeLocators}
                    focus={located ? { index: ready.location.index, nonce } : undefined}
                  />
                </>
              )
              : null}
          </div>
        )
        : null}
    </li>
  )
}

/** One work item linked to a document through `document_link`. */
function DeliverableRow({ entry, t }: { readonly entry: DocumentDeliverableDto; readonly t: Translate }): ReactNode {
  return (
    <li
      className={css.referenceItem}
      data-reference-entry="deliverable"
      data-reference-issue-id={entry.issueId}
      data-reference-issue-type={entry.issueType}
      data-reference-issue-status={entry.issueStatus}
      data-reference-role={entry.role}
      data-reference-relation="document-link"
    >
      <div className={css.referenceHead}>
        <span className={css.referenceKind} data-reference-kind>{issueTypeLabel(entry.issueType, t)}</span>
        <span className={css.referenceTitle}>{entry.title}</span>
        {entry.issueId !== "" ? <span className={css.referenceId}>{entry.issueId}</span> : null}
        <span className={css.referenceTag} data-reference-role-label>{roleLabel(entry.role, t)}</span>
      </div>
      <div className={css.referenceMeta}>
        <span data-reference-issue-status-label>{issueStatusLabel(entry.issueStatus, t)}</span>
        <span data-reference-origin-label>{t("refsOriginDocumentLink")}</span>
      </div>
    </li>
  )
}

/** One document linked to a work item through `document_link`. */
function LinkedDocumentRow({ entry, t }: { readonly entry: IssueLinkedDocumentDto; readonly t: Translate }): ReactNode {
  return (
    <li
      className={css.referenceItem}
      data-reference-entry="linked"
      data-reference-document-id={entry.documentId}
      data-reference-document-kind={entry.kind}
      data-reference-document-source={entry.source}
      data-reference-role={entry.role}
      data-reference-relation="document-link"
    >
      <div className={css.referenceHead}>
        <span className={css.referenceKind} data-reference-kind>{labelOr(t, `docKind_${entry.kind}`, t("refsKindDocument"))}</span>
        <span className={css.referenceTitle}>{entry.title}</span>
        {entry.documentId !== "" ? <span className={css.referenceId}>{entry.documentId}</span> : null}
        <span className={css.referenceTag} data-reference-role-label>{roleLabel(entry.role, t)}</span>
      </div>
      <div className={css.referenceMeta}>
        <span data-reference-origin-label>{t("refsOriginDocumentLink")}</span>
      </div>
    </li>
  )
}

/** One titled group of reference rows. */
function ReferenceSection({
  id,
  title,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly children: ReactNode
}): ReactNode {
  return (
    <section className={css.referenceSection} data-references-section={id} aria-label={title}>
      <h3 className={css.referenceSectionTitle}>{title}</h3>
      <ul className={css.referenceItems}>{children}</ul>
    </section>
  )
}

/** True when the projection describes a document view (which carries deliverables). */
function isDocumentDto(dto: ReferencesDto): dto is DocumentReferencesAvailableDto {
  return "deliverables" in dto
}

/**
 * Whether a projection carries any reference or linked-document row at all.
 * @param dto - available document or work-item projection.
 * @returns `true` when at least one group has rows.
 */
export function hasReferenceRows(dto: ReferencesDto): boolean {
  return (dto.outgoing?.length ?? 0) > 0
    || (dto.incoming?.length ?? 0) > 0
    || (isDocumentDto(dto) ? dto.deliverables?.length ?? 0 : dto.linkedDocuments?.length ?? 0) > 0
}

/**
 * Render the reference groups a document or work-item projection carries.
 * @param props - available projection, optional source for opening citing bodies, dictionary.
 * @returns the non-empty groups, or `null` when every group is empty.
 */
export function ReferenceLists({ dto, source, t }: ReferenceListsProps): ReactNode {
  if (!hasReferenceRows(dto)) return null
  const outgoing = dto.outgoing ?? []
  const incoming = dto.incoming ?? []
  const deliverables: readonly DocumentDeliverableDto[] = isDocumentDto(dto) ? dto.deliverables ?? [] : []
  const linkedDocuments: readonly IssueLinkedDocumentDto[] = isDocumentDto(dto) ? [] : dto.linkedDocuments ?? []
  return (
    <div className={css.referenceLists} data-reference-lists data-reference-for={dto.id}>
      {outgoing.length > 0
        ? (
          <ReferenceSection id="outgoing" title={t("refsOutgoing")}>
            {outgoing.map((entry, index) => (
              <OutgoingRow key={`${entry.locator}:${entry.ordinal}:${index}`} entry={entry} t={t} />
            ))}
          </ReferenceSection>
        )
        : null}
      {incoming.length > 0
        ? (
          <ReferenceSection id="incoming" title={t("refsIncoming")}>
            {incoming.map((entry, index) => (
              <IncomingReferenceRow
                key={`${dto.id}:${entry.sourceKind}:${entry.sourceId}:${entry.locator}:${entry.ordinal}:${index}`}
                entry={entry}
                source={source}
                t={t}
              />
            ))}
          </ReferenceSection>
        )
        : null}
      {deliverables.length > 0
        ? (
          <ReferenceSection id="deliverables" title={t("refsDeliverables")}>
            {deliverables.map((entry, index) => (
              <DeliverableRow key={`${entry.issueId}:${entry.role}:${index}`} entry={entry} t={t} />
            ))}
          </ReferenceSection>
        )
        : null}
      {linkedDocuments.length > 0
        ? (
          <ReferenceSection id="linked" title={t("refsLinkedDocuments")}>
            {linkedDocuments.map((entry, index) => (
              <LinkedDocumentRow key={`${entry.documentId}:${entry.role}:${index}`} entry={entry} t={t} />
            ))}
          </ReferenceSection>
        )
        : null}
    </div>
  )
}
