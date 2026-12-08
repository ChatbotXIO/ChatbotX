"use client"

import { useEffect, useRef, useState } from "react"

/**
 * A button that leaves the page for the WhatsApp start route stays busy until the
 * browser is gone, so a second click cannot start a second session. Coming back
 * with the Back button restores the page from the back-forward cache: free it again.
 */
export function useStartNavigation(): {
  isStarting: boolean
  start: (navigate: () => void) => void
} {
  const [isStarting, setIsStarting] = useState(false)
  // Blocks a second click at once, before the disabled state has rendered.
  const started = useRef(false)
  useEffect(() => {
    const release = (event: PageTransitionEvent) => {
      if (event.persisted) {
        started.current = false
        setIsStarting(false)
      }
    }
    window.addEventListener("pageshow", release)
    return () => window.removeEventListener("pageshow", release)
  }, [])
  const start = (navigate: () => void) => {
    if (started.current) {
      return
    }
    started.current = true
    setIsStarting(true)
    navigate()
  }
  return { isStarting, start }
}
