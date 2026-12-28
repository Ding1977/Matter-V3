import { downloadActions, downloadProgress, shelfVisible, type BrowserDownload, type BrowserDownloadAction } from '../models/downloads.ts'
import { IconDownload } from './Icons.tsx'

export interface DownloadShelfProps {
  readonly downloads: readonly BrowserDownload[]
  readonly onAction: (download: BrowserDownload, action: BrowserDownloadAction) => void
  readonly t: (key: string, fallback?: string) => string
}

const ACTION_LABEL: Record<BrowserDownloadAction, string> = {
  cancel: 'downloadCancel',
  open: 'downloadOpen',
  show: 'downloadShow',
  dismiss: 'downloadDismiss',
}

/** Floating download card in the page viewport, driven purely by host download events. */
export function DownloadShelf(props: DownloadShelfProps) {
  const { t, downloads } = props
  if (!shelfVisible(downloads)) return null
  return (
    <section className={cssShelf()} data-browser-download-shelf="" aria-label={t('downloads', 'Downloads')}>
      <div className={cssHeader()}>
        <span className={cssTitle()}><IconDownload size={14} /><span>{t('downloads', 'Downloads')}</span></span>
      </div>
      {downloads.map(download => {
        const progress = downloadProgress(download)
        return (
          <div className={cssRow()} key={download.id} data-browser-download={download.id} data-browser-download-state={download.state}>
            <div className={cssMeta()}>
              <span className={cssTruncate()} title={download.path ?? download.filename}>{download.filename}</span>
              {download.state === 'in-progress' && progress !== null && (
                <div className={cssTrack()} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                  <div className={cssFill()} style={{ width: `${Math.round(progress * 100)}%` }} />
                </div>
              )}
              {download.state === 'failed' && <span className={cssMuted()}>{t('downloadFailed', 'Download failed')}{download.error === null ? '' : `: ${download.error}`}</span>}
            </div>
            <div className={cssActions()}>
              {downloadActions(download).map(action => (
                <button type="button" key={action} className={cssButton()} data-download-action={action} onClick={() => { props.onAction(download, action) }}>
                  {t(ACTION_LABEL[action], action)}
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </section>
  )
}

let css: Record<string, string | undefined> = {}
export function bindDownloadCss(module: Record<string, string | undefined>): void { css = module }
const cssShelf = () => css.downloadShelf ?? ''
const cssHeader = () => css.downloadHeader ?? ''
const cssTitle = () => css.downloadTitle ?? ''
const cssRow = () => css.downloadRow ?? ''
const cssMeta = () => css.panelRowMeta ?? ''
const cssTruncate = () => css.panelTruncate ?? ''
const cssMuted = () => css.settingsMuted ?? ''
const cssTrack = () => css.progressTrack ?? ''
const cssFill = () => css.progressFill ?? ''
const cssActions = () => css.panelActions ?? ''
const cssButton = () => css.textButton ?? ''
