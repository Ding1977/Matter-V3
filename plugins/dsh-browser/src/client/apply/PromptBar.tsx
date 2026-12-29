import { useEffect, useState } from 'react'
import { promptAcceptsText, promptChoices, type BrowserPromptChoice, type BrowserUiPrompt } from '../models/prompts.ts'

export interface PromptBarProps {
  readonly prompt: BrowserUiPrompt
  readonly onChoice: (prompt: BrowserUiPrompt, choice: BrowserPromptChoice, text?: string) => void
  readonly t: (key: string, fallback?: string) => string
}

const KIND_LABEL: Record<BrowserUiPrompt['kind'], string> = {
  permission: 'promptPermission',
  jsDialog: 'promptJsDialog',
  httpAuth: 'promptHttpAuth',
  certificate: 'promptCertificate',
  fileChooser: 'promptFileChooser',
  externalApp: 'promptGeneric',
  print: 'promptGeneric',
  passkey: 'promptPasskey',
  signInImport: 'promptGeneric',
}

const CHOICE_LABEL: Record<BrowserPromptChoice, string> = {
  'allow-once': 'promptAllowOnce',
  remember: 'promptRemember',
  deny: 'promptDeny',
  accept: 'promptAccept',
  dismiss: 'promptDismiss',
}

function choiceIsPrimary(choice: BrowserPromptChoice): boolean {
  return choice === 'accept' || choice === 'allow-once'
}

/** Floating page prompt card; responses go through the preload bridge. */
export function PromptBar(props: PromptBarProps) {
  const { t, prompt } = props
  const [text, setText] = useState('')
  useEffect(() => { setText('') }, [prompt.requestId])
  const choices = promptChoices(prompt)
  return (
    <section className={cssBar()} data-browser-prompt={prompt.requestId} data-browser-prompt-kind={prompt.kind} role="alert">
      <div className={cssHead()}>
        <span className={cssText()}>{t(KIND_LABEL[prompt.kind], 'Page request')}</span>
        <span className={cssOrigin()} title={prompt.origin}>{prompt.origin}</span>
      </div>
      {prompt.message.length > 0 && <p className={cssMessage()}>{prompt.message}</p>}
      {promptAcceptsText(prompt) && (prompt.kind === 'fileChooser' ? (
        <textarea
          className={cssTextarea()}
          data-browser-prompt-file-paths=""
          value={text}
          rows={2}
          placeholder={t('promptFilePathPlaceholder', 'Absolute file paths, one per line')}
          aria-label={t('promptFilePathPlaceholder', 'Absolute file paths, one per line')}
          onChange={event => { setText(event.currentTarget.value) }}
        />
      ) : (
        <input
          className={cssInput()}
          value={text}
          placeholder={t('promptTextPlaceholder', 'Optional response text')}
          aria-label={t('promptTextPlaceholder', 'Optional response text')}
          onChange={event => { setText(event.currentTarget.value) }}
        />
      ))}
      <div className={cssActions()}>
        {choices.map(choice => (
          <button
            type="button"
            key={choice}
            className={`${cssButton()} ${choiceIsPrimary(choice) ? cssPrimary() : cssSecondary()}`}
            data-prompt-choice={choice}
            onClick={() => { props.onChoice(prompt, choice, promptAcceptsText(prompt) ? text : undefined) }}
          >
            {t(CHOICE_LABEL[choice], choice)}
          </button>
        ))}
      </div>
    </section>
  )
}

let css: Record<string, string | undefined> = {}
export function bindPromptCss(module: Record<string, string | undefined>): void { css = module }
const cssBar = () => css.promptBar ?? ''
const cssHead = () => css.promptHead ?? ''
const cssText = () => css.promptText ?? ''
const cssOrigin = () => css.promptOrigin ?? ''
const cssMessage = () => css.promptMessage ?? ''
const cssInput = () => css.promptInput ?? ''
const cssTextarea = () => css.promptTextarea ?? ''
const cssActions = () => css.promptActions ?? ''
const cssButton = () => css.promptButton ?? ''
const cssPrimary = () => css.promptPrimary ?? ''
const cssSecondary = () => css.promptSecondary ?? ''
