"use client"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { type ReactNode, useEffect, useRef, useState } from "react"

/** Where the person tried to go: a link's address, or one step back. */
type Exit = { href: string } | "back"

const SENTINEL_KEY = "__leaveGuard"

/** The dialog's already translated texts, for a page that needs its own wording. */
export type LeaveGuardCopy = {
  title: string
  body: string
  stay: string
  leave: string
}

/** The in-app link a click would follow, or `null` when the browser or the page handles it. */
function findGuardedHref(event: MouseEvent): string | null {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element)
  ) {
    return null
  }
  const anchor = event.target.closest("a")
  if (
    !anchor?.href ||
    anchor.hasAttribute("download") ||
    (anchor.target && anchor.target !== "_self") ||
    // A bare `#` or `#id` stays on the page.
    anchor.getAttribute("href")?.startsWith("#")
  ) {
    return null
  }
  const url = new URL(anchor.href, window.location.href)
  const isSamePage =
    url.pathname === window.location.pathname &&
    url.search === window.location.search
  // The same address (with or without a hash) leaves nothing: no dialog, and
  // the guard must not stand down for a "leave" that never happens.
  if (url.origin !== window.location.origin || isSamePage) {
    return null
  }
  return `${url.pathname}${url.search}${url.hash}`
}

const isSentinelCurrent = (id: string) =>
  window.history.state?.[SENTINEL_KEY] === id

/**
 * Stops a page with unsaved edits from being left by accident, through the
 * three exits: an in-app link, the browser's back button, and reload or close.
 *
 * While dirty, one tagged "sentinel" history entry sits on top of the page's
 * own, so Back lands on the same URL and the page can ask first. The guard
 * never calls `history.back()` on its own: Next treats that as a restore and
 * drops any router action in flight (a refresh, a redirect after a save). When
 * the page turns clean the sentinel stays, stale; Back from a stale sentinel
 * goes back once more, editing again reuses it, and `navigate` or the dialog's
 * Leave replace it (never stack on it).
 *
 * The caller renders `dialog`, and leaves after a save with `navigate(href)`.
 */
export function useLeaveGuard(
  dirty: boolean,
  options?: {
    /** Own wording, for a page that needs it. */
    copy?: LeaveGuardCopy
    /**
     * Whether the browser's Back button is held too (default). A page that
     * rewrites its own URL in place (the Inbox) turns it off: no sentinel
     * entry is pushed, and only links and reload or close are guarded.
     */
    interceptBack?: boolean
  },
): {
  dialog: ReactNode
  navigate: (href: string) => void
} {
  const t = useTranslations("dialog.leaveGuard")
  const interceptBack = options?.interceptBack ?? true
  const text: LeaveGuardCopy = options?.copy ?? {
    title: t("title"),
    body: t("body"),
    stay: t("stay"),
    leave: t("leave"),
  }
  const router = useRouter()
  const [pendingExit, setPendingExit] = useState<Exit | null>(null)
  const isAllowed = useRef(false)
  const isDirty = useRef(dirty)
  const sentinelId = useRef<string | null>(null)
  isDirty.current = dirty

  const hasSentinel = () =>
    sentinelId.current !== null && isSentinelCurrent(sentinelId.current)

  const goTo = (href: string) => {
    if (hasSentinel()) {
      router.replace(href)
    } else {
      router.push(href)
    }
  }

  const navigate = (href: string) => {
    isAllowed.current = true
    goTo(href)
  }

  useEffect(() => {
    if (!dirty) {
      return
    }
    isAllowed.current = false
    // Take over a sentinel already on the current entry (a stale one from an
    // earlier edit, or from an earlier instance of this page), and push a new
    // one only when there is none.
    const onEntry: unknown = interceptBack
      ? window.history.state?.[SENTINEL_KEY]
      : undefined
    const id = typeof onEntry === "string" ? onEntry : crypto.randomUUID()
    sentinelId.current = interceptBack ? id : null

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isAllowed.current) {
        event.preventDefault()
      }
    }

    // Capture phase, so the guard runs before the link's own handler.
    const onClick = (event: MouseEvent) => {
      if (isAllowed.current) {
        return
      }
      const href = findGuardedHref(event)
      if (href === null) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setPendingExit({ href })
    }

    if (interceptBack && typeof onEntry !== "string") {
      window.history.pushState(
        { ...window.history.state, [SENTINEL_KEY]: id },
        "",
        window.location.href,
      )
    }
    window.addEventListener("beforeunload", onBeforeUnload)
    document.addEventListener("click", onClick, true)
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload)
      document.removeEventListener("click", onClick, true)
    }
  }, [dirty, interceptBack])

  useEffect(() => {
    const onPopState = () => {
      const id = sentinelId.current
      // Landing on the sentinel (Forward) leaves the page where it is.
      if (isAllowed.current || id === null || isSentinelCurrent(id)) {
        return
      }
      if (isDirty.current) {
        setPendingExit("back")
        return
      }
      // Clean, and the person pressed Back from the stale sentinel: that
      // entry was ours, so one more step is what Back meant.
      sentinelId.current = null
      window.history.back()
    }
    window.addEventListener("popstate", onPopState)
    return () => window.removeEventListener("popstate", onPopState)
  }, [])

  const stay = () => {
    if (pendingExit === "back" && sentinelId.current) {
      window.history.pushState(
        { ...window.history.state, [SENTINEL_KEY]: sentinelId.current },
        "",
        window.location.href,
      )
    }
    setPendingExit(null)
  }

  const leave = () => {
    const exit = pendingExit
    // Set first: closing the dialog reports `onOpenChange(false)` after this.
    isAllowed.current = true
    setPendingExit(null)
    if (exit === "back") {
      window.history.back()
    } else if (exit) {
      goTo(exit.href)
    }
  }

  const dialog = (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open && pendingExit !== null && !isAllowed.current) {
          stay()
        }
      }}
      open={pendingExit !== null}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{text.title}</AlertDialogTitle>
          <AlertDialogDescription>{text.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{text.stay}</AlertDialogCancel>
          <AlertDialogAction onClick={leave}>{text.leave}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  return { dialog, navigate }
}
