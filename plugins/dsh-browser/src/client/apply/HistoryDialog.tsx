import type { HistoryEntryView } from '../models/history.ts'
import { historyHost } from '../models/history.ts'
import { IconClock, IconClose, IconRefresh, IconTrash } from './Icons.tsx'

export interface HistoryDialogProps {
  readonly entries: readonly HistoryEntryView[]
  readonly query: string
  readonly loading: boolean
  readonly error: string | null
  readonly onQueryChange: (value: string) => void
  readonly onReload: () => void
  readonly onClear: () => void
  readonly onClose: () => void
  readonly t: (key: string, fallback?: string) => string
}

/** Floating browsing-history panel in the browser tab; entries come from /dsh-browser history.list. */
export function HistoryDialog(props: HistoryDialogProps) {
  const { t } = props
  return (
    <section className={cssPanel()} data-browser-history="" aria-label={t('historyTitle', 'Browsing history')}>
      <div className={cssHeader()}>
        <h3 className={cssTitle()}><IconClock size={14} /><span>{t('historyTitle', 'Browsing history')}</span></h3>
        <div className={cssActions()}>
          <button type="button" className={cssIconButton()} aria-label={t('reload', 'Reload')} title={t('reload', 'Reload')} onClick={props.onReload}><IconRefresh size={14} /></button>
          <button type="button" className={cssIconButton()} aria-label={t('historyClear', 'Clear history')} title={t('historyClear', 'Clear history')} disabled={props.entries.length === 0} onClick={props.onClear}><IconTrash size={14} /></button>
          <button type="button" className={cssIconButton()} aria-label={t('close', 'Close')} title={t('close', 'Close')} onClick={props.onClose}><IconClose size={14} /></button>
        </div>
      </div>
      <div className={cssBody()}>
        <input
          className={cssField()}
          value={props.query}
          placeholder={t('historySearch', 'Search history')}
          aria-label={t('historySearch', 'Search history')}
          onChange={event => { props.onQueryChange(event.currentTarget.value) }}
        />
        {props.loading && <div className={cssMuted()} role="status">{t('loading', 'Loading…')}</div>}
        {props.error !== null && <div className={cssError()} role="alert">{props.error}</div>}
        {!props.loading && props.entries.length === 0
          ? <p className={cssEmpty()}>{t('historyEmpty', 'No browsing history')}</p>
          : (
            <ul className={cssList()}>
              {props.entries.map(entry => (
                <li className={cssRow()} key={`${entry.url}-${String(entry.visitedAt)}`} data-browser-history-row="">
                  <div className={cssRowMeta()}>
                    <span className={cssTruncate()} title={entry.url}>{entry.title || historyHost(entry.url) || entry.url}</span>
                    <span className={cssMuted()} title={entry.url}>{historyHost(entry.url) || entry.url}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </div>
    </section>
  )
}

let css: Record<string, string | undefined> = {}
export function bindHistoryCss(module: Record<string, string | undefined>): void { css = module }
const cssPanel = () => css.historyPanel ?? ''
const cssHeader = () => css.popoverHeader ?? ''
const cssTitle = () => css.popoverTitle ?? ''
const cssIconButton = () => css.iconButton ?? ''
const cssBody = () => css.panelBody ?? ''
const cssField = () => css.settingsField ?? ''
const cssMuted = () => css.settingsMuted ?? ''
const cssError = () => css.error ?? ''
const cssEmpty = () => css.panelEmpty ?? ''
const cssList = () => css.panelList ?? ''
const cssRow = () => css.historyRow ?? ''
const cssRowMeta = () => css.panelRowMeta ?? ''
const cssTruncate = () => css.panelTruncate ?? ''
const cssActions = () => css.panelActions ?? ''
