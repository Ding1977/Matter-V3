/**
 * Normalization of external link targets for derived citation edges.
 *
 * The normal form is what an edge stores in `targetId`: a URL without its
 * fragment, so two spellings of the same destination point at one target and the
 * readable anchor travels separately in `anchor`. Normalization never fetches,
 * never follows redirects and never guesses a title.
 *
 * @module @matter/references/url
 */

/** Normalized external target: the URL without fragment, and the decoded anchor. */
export interface NormalizedUrl {
  /** URL without the fragment, or the author's text when it cannot be parsed. */
  readonly targetId: string
  /** Decoded fragment without `#`; `""` when absent. */
  readonly anchor: string
}

/**
 * Decode one fragment, keeping the raw text when it holds an invalid escape.
 * @param raw - fragment without `#`, as written.
 * @returns decoded text.
 */
export function decodeAnchor(raw: string): string {
  if (raw === "") return ""
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * Split an anchor off a target written as a URL and normalize what remains.
 *
 * A URL the parser rejects is kept verbatim as the target with no anchor, so an
 * unusual destination still produces an edge instead of being dropped.
 * @param href - destination an author wrote.
 * @returns normalized target and decoded anchor.
 */
export function normalizeUrlTarget(href: string): NormalizedUrl {
  let parsed: URL
  try {
    parsed = new URL(href)
  } catch {
    return { targetId: href, anchor: "" }
  }
  const rawHash = parsed.hash
  const anchor = decodeAnchor(rawHash.startsWith("#") ? rawHash.slice(1) : rawHash)
  parsed.hash = ""
  if (parsed.search === "") parsed.search = ""
  if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/"
  return { targetId: parsed.href, anchor }
}

/**
 * Normalize a URL that carries no fragment.
 *
 * Scheme and host are lowercased and the default port is dropped by the WHATWG
 * URL parser. The path keeps its case and percent-encoding, dot segments fold,
 * an empty query loses its `?`, a trailing `/` survives only on the root path,
 * and the fragment is always removed. Text the parser rejects is kept verbatim.
 * @param raw - URL, with or without a fragment that is dropped here.
 * @returns normalized URL.
 */
export function normalizeUrlWithoutAnchor(raw: string): string {
  return normalizeUrlTarget(raw).targetId
}
