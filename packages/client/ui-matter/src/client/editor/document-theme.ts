/**
 * DSH 深浅主题跟踪：读取宿主在 `body` 上的 `data-ds-dark-theme` 标记。
 *
 * 编辑器的配色由宿主语义令牌与 BlockNote 主题桥接共同决定，因此只需向
 * BlockNoteView 传 `"light" | "dark"`，无需写入或修改任何宿主属性。
 *
 * @module @matter/ui-matter/client/editor/document-theme
 */

import { useEffect, useState } from "react"

/** Track the DSH body dark-theme marker. */
export function useDocumentTheme(): "light" | "dark" {
  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.body.hasAttribute("data-ds-dark-theme"))
  useEffect(() => {
    const target = document.body
    const observer = new MutationObserver(() => { setDark(target.hasAttribute("data-ds-dark-theme")) })
    observer.observe(target, { attributes: true, attributeFilter: ["data-ds-dark-theme"] })
    return () => { observer.disconnect() }
  }, [])
  return dark ? "dark" : "light"
}
