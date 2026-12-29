/**
 * Install the CSS Modules output as one plugin-owned style node, removed when
 * the plugin fiber unloads (same standalone-loader pattern as dsh-mail).
 */
export function installBrowserStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.setAttribute('data-dsh-browser-styles', '')
  style.textContent = typeof __DSH_BROWSER_STYLES__ === 'string' ? __DSH_BROWSER_STYLES__ : ''
  document.head.appendChild(style)
  return () => { style.remove() }
}
