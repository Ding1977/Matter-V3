/**
 * Browser-safe file address helpers matching the DSH `file` resource grammar.
 * Vendored locally because client bundles must not import Harness Client packages.
 */
export type FileAddress =
  | { readonly scope: 'session'; readonly sessionId: string; readonly path: string }
  | { readonly scope: 'absolute'; readonly path: string }

const PREFIX = 'dsh-resource://file/'

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

function encodePath(path: string): string {
  return path.split('/').map(encodeSegment).join('/')
}

export function sessionFileAddress(sessionId: string, path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  return `${PREFIX}session/${encodeSegment(sessionId)}/${encodePath(normalized)}`
}

export function absoluteFileAddress(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const unc = normalized.startsWith('//')
  const absolute = normalized.replace(/^\/+/, '')
  return `${PREFIX}absolute/${unc ? '/' : ''}${encodePath(absolute)}`
}

export function parseFileAddress(address: string): FileAddress | undefined {
  try {
    if (!address.startsWith(PREFIX)) return undefined
    const end = address.search(/[?#]/)
    const [scope, ...rest] = address.slice(PREFIX.length, end === -1 ? undefined : end).split('/')
    if (scope === 'session') {
      const [id, ...segments] = rest
      if (id === undefined || id === '' || segments.length === 0) return undefined
      return { scope, sessionId: decodeURIComponent(id), path: segments.map(decodeURIComponent).join('/') }
    }
    if (scope === 'absolute') {
      const unc = rest[0] === '' && rest.length > 1
      const segments = (unc ? rest.slice(1) : rest).map(decodeURIComponent)
      if (segments.length === 0 || segments[0] === '') return undefined
      if (unc) return { scope, path: `//${segments.join('/')}` }
      return { scope, path: /^[A-Za-z]:$/.test(segments[0]!) ? segments.join('/') : `/${segments.join('/')}` }
    }
    return undefined
  } catch {
    return undefined
  }
}

export function isAbsoluteFilePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')
}

/** Resolve an absolute file path from resource metadata, the address, and the session working directory. */
export function resolveAbsolutePath(input: {
  address?: string | undefined
  metaAbsolutePath?: string | undefined
  cwd?: string | undefined
}): string | undefined {
  if (typeof input.metaAbsolutePath === 'string' && input.metaAbsolutePath !== '') return input.metaAbsolutePath
  if (input.address === undefined) return undefined
  const parsed = parseFileAddress(input.address)
  if (parsed === undefined) return undefined
  if (parsed.scope === 'absolute') return parsed.path
  if (isAbsoluteFilePath(parsed.path)) return parsed.path
  const cwd = input.cwd
  if (cwd === undefined || cwd === '') return undefined
  const base = cwd.replace(/[/\\]+$/, '')
  const sep = /^[A-Za-z]:\\/.test(cwd) || cwd.startsWith('\\\\') ? '\\' : '/'
  return `${base}${sep}${parsed.path.replace(/^\.?[/\\]+/, '')}`
}

export function basenameOfPath(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  return index === -1 ? normalized : normalized.slice(index + 1)
}

export function parentDirOfPath(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  return index <= 0 ? normalized : normalized.slice(0, index)
}
