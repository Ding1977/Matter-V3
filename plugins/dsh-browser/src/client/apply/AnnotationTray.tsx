import type { BrowserAnnotation } from '../../shared/annotations.ts'
import { annotationAnchorSummary, annotationDrawingCount, annotationStatusKey } from '../models/annotations.ts'
import { siteDisplayLabel } from '../models/toolbar.ts'
import { IconClose, IconCopy, IconSend, IconTrash } from './Icons.tsx'

export interface AnnotationTrayProps {
  readonly annotations: readonly BrowserAnnotation[]
  readonly busy: boolean
  readonly error: string | null
  readonly onDeliver: (id: string) => void
  readonly onRemove: (id: string) => void
  readonly onCopy: (annotation: BrowserAnnotation) => void
  readonly onClose: () => void
  readonly t: (key: string, fallback?: string) => string
}

/** Standalone annotation content list; never mixed into the element picker/commenter. */
export function AnnotationTray(props: AnnotationTrayProps) {
  const { t } = props
  return (
    <section className={cssPanel()} data-browser-annotations="" aria-label={t('annotationsTitle', 'Page annotations')}>
      <div className={cssHeader()}>
        <h3 className={cssTitle()}>{t('notesShort', '批注')} <span className={cssCount()}>{props.annotations.length}</span></h3>
        <button type="button" className={cssIconButton()} aria-label={t('close', 'Close')} title={t('close', 'Close')} onClick={props.onClose}><IconClose size={14} /></button>
      </div>
      <div className={cssBody()}>
        {props.error !== null && <div className={cssError()} role="alert">{props.error}</div>}
        {props.annotations.length === 0
          ? <p className={cssEmpty()}>{t('annotationEmpty', 'No annotations on this page yet')}</p>
          : (
            <ul className={cssList()}>
              {props.annotations.map((annotation, index) => {
                const status = annotationStatusKey(annotation)
                const anchor = annotationAnchorSummary(annotation)
                const drawingCount = annotationDrawingCount(annotation.styleEvidence)
                return (
                  <li className={cssRow()} key={annotation.id} data-browser-annotation={annotation.id} data-annotation-evidence={annotation.styleEvidence === null ? 'false' : 'true'}>
                    <span className={cssNoteIndex()}>{index + 1}</span>
                    <div className={cssNoteContent()}>
                      <span className={cssNoteText()} title={annotation.note}>{annotation.note}</span>
                      <div className={cssNoteMeta()}>
                        {anchor.length > 0 && <span className={cssNoteChip()} title={anchor}>{anchor}</span>}
                        <span className={cssNoteHost()} title={annotation.pageUrl}>{siteDisplayLabel(annotation.pageUrl) || annotation.pageUrl}</span>
                        {annotation.screenshotPath !== null && <span className={cssNoteChip()} title={annotation.screenshotPath}>{t('annotationScreenshot', 'Screenshot attached')}</span>}
                        {drawingCount > 0 && <span className={cssNoteChip()} data-annotation-drawings={String(drawingCount)}>{t('annotationDrawings', 'Drawings attached')}: {drawingCount}</span>}
                        {status === 'stale' && <span className={cssNoteChip()}>{t('annotationStale', 'Page navigated; annotation is stale')}</span>}
                        {status === 'delivered' && <span className={cssNoteChip()}>{t('annotationDelivered', 'Delivered')}</span>}
                      </div>
                    </div>
                    <div className={cssNoteActions()}>
                      {status === 'unsent' && (
                        <button type="button" className={cssIconButton()} disabled={props.busy} aria-label={t('annotationDeliver', 'Send to session')} title={t('annotationDeliver', 'Send to session')} onClick={() => { props.onDeliver(annotation.id) }}><IconSend size={14} /></button>
                      )}
                      <button type="button" className={cssIconButton()} aria-label={t('annotationCopy', 'Copy')} title={t('annotationCopy', 'Copy')} onClick={() => { props.onCopy(annotation) }}><IconCopy size={14} /></button>
                      <button type="button" className={cssIconButton()} disabled={props.busy} aria-label={t('annotationRemove', 'Remove')} title={t('annotationRemove', 'Remove')} onClick={() => { props.onRemove(annotation.id) }}><IconTrash size={14} /></button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
      </div>
    </section>
  )
}

let css: Record<string, string | undefined> = {}
export function bindAnnotationCss(module: Record<string, string | undefined>): void { css = module }
const cssPanel = () => css.notesPanel ?? ''
const cssHeader = () => css.popoverHeader ?? ''
const cssTitle = () => css.notesTitle ?? ''
const cssCount = () => css.annotationCount ?? ''
const cssIconButton = () => css.iconButton ?? ''
const cssBody = () => css.notesBody ?? ''
const cssError = () => css.error ?? ''
const cssEmpty = () => css.panelEmpty ?? ''
const cssList = () => css.noteList ?? ''
const cssRow = () => css.noteRow ?? ''
const cssNoteIndex = () => css.noteIndex ?? ''
const cssNoteContent = () => css.noteContent ?? ''
const cssNoteText = () => css.noteText ?? ''
const cssNoteMeta = () => css.noteMeta ?? ''
const cssNoteChip = () => css.noteChip ?? ''
const cssNoteHost = () => css.noteHost ?? ''
const cssNoteActions = () => css.noteActions ?? ''
