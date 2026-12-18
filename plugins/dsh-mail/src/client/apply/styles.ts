/**
 * Install the CSS Modules output as one plugin-owned style node.
 *
 * The official client loader serves package styles from its module manifest;
 * this standalone bundle has no manifest writer, so the plugin installs the
 * compiled stylesheet for its own fiber lifetime instead of writing module-
 * level document side effects. The disposer removes the node on unload.
 */
export function installMailStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.setAttribute('data-dsh-mail-styles', '')
  style.textContent = typeof __DSH_MAIL_STYLES__ === 'string' ? __DSH_MAIL_STYLES__ : ''
  document.head.appendChild(style)
  return () => { style.remove() }
}
