import { IconChevronDown, IconChevronUp, IconClose, IconSearch } from './Icons.tsx'

export interface FindBarProps {
  readonly query: string
  readonly matches: number
  readonly activeOrdinal: number
  readonly onQueryChange: (value: string) => void
  readonly onNext: () => void
  readonly onPrevious: () => void
  readonly onClose: () => void
  readonly t: (key: string, fallback?: string) => string
}

/** Floating in-page find bar backed by Electron webview.findInPage/stopFindInPage. */
export function FindBar(props: FindBarProps) {
  const { t } = props
  const count = props.matches > 0 ? `${String(props.activeOrdinal)}/${String(props.matches)}` : '0/0'
  return (
    <section className={cssBar()} data-browser-find-bar="" aria-label={t('find', 'Find')}>
      <span className={cssLeading()}><IconSearch size={14} /></span>
      <input
        className={cssInput()}
        data-browser-find-input=""
        autoFocus
        value={props.query}
        placeholder={t('findPlaceholder', 'Find in page')}
        aria-label={t('findPlaceholder', 'Find in page')}
        spellCheck={false}
        onChange={event => { props.onQueryChange(event.currentTarget.value) }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            if (event.shiftKey) props.onPrevious()
            else props.onNext()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            props.onClose()
          }
        }}
      />
      <span className={cssCount()} data-browser-find-count="">{count}</span>
      <button type="button" className={cssTool()} aria-label={t('findPrevious', 'Previous')} title={t('findPrevious', 'Previous')} onClick={props.onPrevious}><IconChevronUp size={14} /></button>
      <button type="button" className={cssTool()} aria-label={t('findNext', 'Next')} title={t('findNext', 'Next')} onClick={props.onNext}><IconChevronDown size={14} /></button>
      <button type="button" className={cssTool()} aria-label={t('close', 'Close')} title={t('close', 'Close')} onClick={props.onClose}><IconClose size={14} /></button>
    </section>
  )
}

let css: Record<string, string | undefined> = {}
export function bindFindCss(module: Record<string, string | undefined>): void { css = module }
const cssBar = () => css.findBar ?? ''
const cssInput = () => css.findInput ?? ''
const cssCount = () => css.findCount ?? ''
const cssTool = () => css.iconButton ?? ''
const cssLeading = () => css.findLeading ?? ''
