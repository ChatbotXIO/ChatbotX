"use client"

import { useEffect, useRef } from "react"

const OPENED_PATH = "/connect-link/opened"

/**
 * Tells the server the page was opened, once, after it hydrated: link previews
 * and scanners that never run scripts do not count. Fire-and-forget by design:
 * "Last opened" is informational, so a lost beacon has no effect on the visitor
 * and there is nothing to retry or show.
 */
export function ConnectLinkOpenedBeacon({ token }: { token: string }) {
  const sentRef = useRef(false)

  useEffect(() => {
    if (sentRef.current) {
      return
    }
    sentRef.current = true
    fetch(OPENED_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      keepalive: true,
      cache: "no-store",
      referrerPolicy: "no-referrer",
    }).catch(() => undefined)
  }, [token])

  return null
}
