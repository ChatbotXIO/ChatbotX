"use client"

import { type RefObject, useLayoutEffect, useState } from "react"

function isHidden(node: Element): boolean {
  return node.getClientRects().length === 0
}

/**
 * A number that goes up each time `ref`'s node turns from hidden
 * (`display: none` on it or an ancestor) to shown.
 *
 * `react-rnd` measures each layer's offset from its parent once, when it
 * mounts, from on-screen positions. A client-side navigation (Create → Edit)
 * mounts the editor while the new page is still hidden, so every position
 * reads as 0: the measured offset becomes `-x`, and each layer is drawn at
 * twice its real `x`/`y` until the page is reloaded. Keying the layers on this
 * version remounts them once the canvas is visible, so they measure again
 * against the real layout. The saved document is not affected.
 */
export function useShownLayoutVersion(ref: RefObject<Element | null>): number {
  const [version, setVersion] = useState(0)

  useLayoutEffect(() => {
    const node = ref.current
    if (!node || typeof ResizeObserver === "undefined") {
      return
    }

    let hidden = isHidden(node)
    const observer = new ResizeObserver(() => {
      const nowHidden = isHidden(node)
      if (hidden && !nowHidden) {
        setVersion((current) => current + 1)
      }
      hidden = nowHidden
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [ref])

  return version
}
