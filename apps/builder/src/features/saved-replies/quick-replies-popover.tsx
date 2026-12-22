"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Popover, PopoverContent } from "@chatbotx.io/ui/components/ui/popover"
import { useTranslations } from "next-intl"
import {
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { useSavedReplies } from "./provider/saved-reply-hook"
import { SavedReplyImagesSummary } from "./saved-reply-image-thumbnails"
import type { SavedReplyResource } from "./schema/resource"
import { findSlashToken, matchSavedReplies, type TextRange } from "./slash-menu"

type SavedReplySlashPopoverProps = {
  inputValue: string
  /** `range` is the typed "/shortcut" the reply takes the place of. */
  onSelect: (savedReply: SavedReplyResource, range: TextRange) => void
  /**
   * Most images the current conversation can send. A reply carrying more
   * shows a warning, since its extra images will be dropped on select.
   */
  imageLimit?: number
  children: ReactElement
}

export const QuickRepliesPopover = ({
  inputValue,
  onSelect,
  imageLimit,
  children,
}: SavedReplySlashPopoverProps) => {
  const t = useTranslations()
  const [activeIndex, setActiveIndex] = useState(0)
  // Null until the input reports one: the caret is then at the end of the text.
  const [caret, setCaret] = useState<number | null>(null)
  // The token the menu was closed on: it stays closed until that token changes.
  const [dismissedToken, setDismissedToken] = useState<string | null>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const workspaceId = useWorkspaceId()
  const token = findSlashToken(
    inputValue,
    Math.min(caret ?? inputValue.length, inputValue.length),
  )
  const keyword = token?.keyword ?? ""
  const tokenKey = token ? `${token.start}:${keyword}` : null
  const { data: savedReplies = [], isLoading } = useSavedReplies(workspaceId, {
    enabled: token !== null,
  })

  const filteredSavedReplies = useMemo(
    () => matchSavedReplies(savedReplies, keyword),
    [keyword, savedReplies],
  )

  // A message that starts with a slash is a shortcut being typed, so a miss is
  // reported. Later in a message ("500k /month") a miss is ordinary text.
  const isShortcutOnly =
    token !== null && !inputValue.slice(0, token.start).trim()
  const open =
    tokenKey !== null &&
    tokenKey !== dismissedToken &&
    (isLoading || filteredSavedReplies.length > 0 || isShortcutOnly)

  useEffect(() => {
    // Leaving the shortcut and coming back to it is not a change.
    if (tokenKey !== null) {
      setActiveIndex(0)
      setDismissedToken((current) => (current === tokenKey ? current : null))
    }
  }, [tokenKey])

  useEffect(() => {
    if (filteredSavedReplies.length === 0) {
      setActiveIndex(0)
      return
    }

    if (activeIndex >= filteredSavedReplies.length) {
      setActiveIndex(0)
    }
  }, [activeIndex, filteredSavedReplies.length])

  useEffect(() => {
    if (!open || filteredSavedReplies.length === 0) {
      return
    }

    const activeOption = optionRefs.current.at(activeIndex)
    activeOption?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    })
  }, [activeIndex, filteredSavedReplies.length, open])

  const dismiss = useCallback(() => setDismissedToken(tokenKey), [tokenKey])

  const select = useCallback(
    (savedReply: SavedReplyResource) => {
      if (token) {
        onSelect(savedReply, token)
        dismiss()
      }
    },
    [dismiss, onSelect, token],
  )

  const syncCaret = useCallback((event: SyntheticEvent) => {
    if (event.target instanceof HTMLTextAreaElement) {
      setCaret(event.target.selectionStart)
    }
  }, [])

  // Coming back to the box with a shortcut still in it (a reply whose
  // confirmation was cancelled) opens the menu again, so Enter does not send it.
  const onFocusCapture = useCallback((event: SyntheticEvent) => {
    if (event.target instanceof HTMLTextAreaElement) {
      setDismissedToken(null)
    }
  }, [])

  const onKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!open) {
        return
      }

      if (
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        event.key === "Process"
      ) {
        return
      }

      if (filteredSavedReplies.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault()
          event.stopPropagation()
          setActiveIndex((prev) => (prev + 1) % filteredSavedReplies.length)
          return
        }

        if (event.key === "ArrowUp") {
          event.preventDefault()
          event.stopPropagation()
          setActiveIndex(
            (prev) =>
              (prev - 1 + filteredSavedReplies.length) %
              filteredSavedReplies.length,
          )
          return
        }
      }

      const selected = filteredSavedReplies.at(activeIndex)
      // Enter is taken even with nothing to insert (no match, still loading),
      // so the composer never sends a half-typed shortcut to the customer.
      // Escape closes the menu and gives Enter back to the composer.
      if (
        !event.shiftKey &&
        (event.key === "Enter" || (event.key === "Tab" && selected))
      ) {
        event.preventDefault()
        event.stopPropagation()
        if (selected) {
          select(selected)
        }
        return
      }

      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }
    },
    [activeIndex, dismiss, filteredSavedReplies, open, select],
  )

  return (
    // The popover is driven entirely by the input (a "/shortcut" at the caret),
    // so it needs an anchor, not a trigger: `Popover.Trigger` would apply Base UI's
    // non-native button keyboard handling to the textarea and swallow every
    // Space keypress (and stamp it with `role="button"`).
    <div
      onFocusCapture={onFocusCapture}
      onInputCapture={syncCaret}
      onKeyDownCapture={onKeyDownCapture}
      onSelectCapture={syncCaret}
      ref={anchorRef}
    >
      <Popover
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            dismiss()
          }
        }}
        open={open}
      >
        {children}
        <PopoverContent
          align="start"
          anchor={anchorRef}
          className="max-h-75 w-[min(100vw-2rem,25rem)] overflow-y-auto p-0"
          initialFocus={false}
          side="top"
        >
          {isLoading ? (
            <div className="px-2 py-3 text-muted-foreground text-sm">
              {t("messages.loadingData")}
            </div>
          ) : null}

          {!isLoading && filteredSavedReplies.length === 0 ? (
            <div className="px-2 py-3 text-muted-foreground text-sm">
              {savedReplies.length === 0
                ? t("messages.noDataAvailable")
                : t("messages.noSavedReplyMatches", {
                    shortcut: `/${keyword}`,
                  })}
            </div>
          ) : null}

          {isLoading
            ? null
            : filteredSavedReplies.map((reply, index) => (
                <Button
                  className={`flex h-auto w-full flex-col items-start justify-between gap-3 rounded-none border-b px-4 py-3 text-start hover:bg-accent ${
                    index === activeIndex ? "bg-accent" : "hover:bg-accent"
                  }`}
                  key={reply.id}
                  onClick={() => select(reply)}
                  ref={(element) => {
                    optionRefs.current[index] = element
                  }}
                  type="button"
                  variant="ghost"
                >
                  <p className="truncate font-semibold text-sm">
                    {reply.shortcut}
                  </p>
                  <p className="wrap-break-word line-clamp-2 whitespace-normal text-muted-foreground text-xs">
                    {reply.text}
                  </p>
                  <SavedReplyImagesSummary images={reply.images} />
                  {imageLimit !== undefined &&
                  reply.images.length > imageLimit ? (
                    <p className="text-amber-700 text-xs dark:text-amber-500">
                      {t("messages.savedReplyImagesNotSentHere")}
                    </p>
                  ) : null}
                </Button>
              ))}
        </PopoverContent>
      </Popover>
    </div>
  )
}
