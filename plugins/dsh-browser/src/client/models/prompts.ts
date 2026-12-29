export type BrowserPromptKind =
  | 'permission'
  | 'jsDialog'
  | 'httpAuth'
  | 'certificate'
  | 'fileChooser'
  | 'externalApp'
  | 'print'
  | 'passkey'
  | 'signInImport'

export interface BrowserUiPrompt {
  readonly requestId: string
  readonly kind: BrowserPromptKind
  readonly origin: string
  readonly message: string
  readonly details?: Readonly<Record<string, unknown>>
}

export interface BrowserPromptResponse {
  readonly decision?: 'allow-once' | 'deny' | 'remember'
  readonly accept?: boolean
  readonly text?: string
}

export type BrowserPromptChoice = 'allow-once' | 'deny' | 'remember' | 'accept' | 'dismiss'

/** Add a prompt to the queue, dropping duplicate deliveries of the same requestId. */
export function enqueuePrompt(queue: readonly BrowserUiPrompt[], prompt: BrowserUiPrompt): BrowserUiPrompt[] {
  if (queue.some(item => item.requestId === prompt.requestId)) return [...queue]
  return [...queue, prompt]
}

export function currentPrompt(queue: readonly BrowserUiPrompt[]): BrowserUiPrompt | null {
  return queue[0] ?? null
}

export function resolvePrompt(queue: readonly BrowserUiPrompt[], requestId: string): BrowserUiPrompt[] {
  return queue.filter(item => item.requestId !== requestId)
}

/** Translate a UI choice into the scoped response sent back to Electron main. */
export function promptResponseFor(prompt: BrowserUiPrompt, choice: BrowserPromptChoice, text?: string): BrowserPromptResponse | null {
  if (prompt.kind === 'permission') {
    if (choice === 'allow-once' || choice === 'deny' || choice === 'remember') return { decision: choice }
    return null
  }
  if (prompt.kind === 'jsDialog') {
    if (choice === 'accept') return text === undefined ? { accept: true } : { accept: true, text: text.slice(0, 10_000) }
    if (choice === 'dismiss') return { accept: false }
    return null
  }
  if (choice === 'accept') return text === undefined ? { accept: true } : { accept: true, text: text.slice(0, 10_000) }
  if (choice === 'dismiss' || choice === 'deny') return { accept: false }
  return null
}

export function promptChoices(prompt: BrowserUiPrompt): readonly BrowserPromptChoice[] {
  if (prompt.kind === 'permission') return ['allow-once', 'remember', 'deny']
  if (prompt.kind === 'jsDialog') return ['accept', 'dismiss']
  return ['accept', 'dismiss']
}

export function promptAcceptsText(prompt: BrowserUiPrompt): boolean {
  return prompt.kind === 'jsDialog' || prompt.kind === 'httpAuth' || prompt.kind === 'passkey' || prompt.kind === 'fileChooser'
}

export const MAX_FILE_CHOOSER_PATHS = 5

function isAbsoluteLocalPath(value: string): boolean {
  if (value.length === 0 || value.length > 1_024 || value.includes('\0')) return false
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
}

/** Parse newline-separated absolute file paths for a file chooser prompt response. */
export function parseFileChooserPaths(text: string): { readonly ok: true; readonly paths: readonly string[] } | { readonly ok: false } {
  const paths: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || paths.includes(trimmed)) continue
    if (!isAbsoluteLocalPath(trimmed)) return { ok: false }
    paths.push(trimmed)
    if (paths.length > MAX_FILE_CHOOSER_PATHS) return { ok: false }
  }
  if (paths.length === 0) return { ok: false }
  return { ok: true, paths }
}
