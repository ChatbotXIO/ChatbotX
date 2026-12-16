"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { useEffect, useRef, useState } from "react"
import type { z } from "zod"
import {
  AI_TONES,
  type AiTone,
} from "@/features/social-posts/hooks/use-ai-assist-labels"
import { appendHashtag } from "@/features/social-posts/lib/composer-state"
import {
  type SheetAction,
  type SheetIntent,
  sheetRequestOf,
} from "../lib/ai-sheet-request"
import { defaultWritingToggles } from "../lib/writing-defaults"
import {
  readWritingPreferences,
  saveWritingPreferences,
  type WritingPreferences,
} from "../lib/writing-preferences"
import type { generatePostTextResource } from "../schema"
import { usePostTextCall } from "./use-post-text-call"

export type SheetVariant = z.infer<
  typeof generatePostTextResource
>["variants"][number]

const SPACES = /\s+/

/** Whether `tag` is already one of the words of `words` (`#sale` is not in `#salesday`). */
const hasHashtag = (words: string, tag: string): boolean =>
  words.toLowerCase().split(SPACES).includes(tag.toLowerCase())

type SheetSession = {
  intent: SheetIntent
  /** The seller's own words when the sheet opened. */
  text: string
}

/**
 * The calls behind the AI sheet. One press is one model call with a new key
 * (so a retry after a failure is a new call, never a replay); opening the
 * sheet asks nothing by itself. Closing forgets the session and the call, so
 * an answer that arrives late is dropped. The tone and emoji the seller
 * chooses are remembered per workspace, like the old popover's choices.
 */
export const useAiSheetRun = (props: {
  destinationIds: string[]
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  providers: SocialProvider[]
  workspaceId: string
}) => {
  const { destinationIds, language, providers, workspaceId } = props
  const [session, setSession] = useState<SheetSession | null>(null)
  const [selected, setSelected] = useState(0)
  const [variants, setVariants] = useState<SheetVariant[]>([])
  const [lastAction, setLastAction] = useState<SheetAction>("first")
  const shown = useRef<string[]>([])
  const [preferences, setPreferences] = useState<WritingPreferences>({})
  // Read after mount: the server render has no storage.
  useEffect(() => {
    setPreferences(readWritingPreferences(workspaceId))
  }, [workspaceId])
  const tone: AiTone | undefined = AI_TONES.find(
    (item) => item === preferences.tone,
  )
  const emoji = preferences.emoji ?? defaultWritingToggles(providers).emoji

  const generate = usePostTextCall(workspaceId, { language })

  const run = (
    current: SheetSession,
    action: SheetAction,
    all: readonly string[],
  ) => {
    if (generate.isPending) {
      return
    }
    setLastAction(action)
    const perChannel = variants.some((variant) => variant.provider)
    const chosen = perChannel ? undefined : variants[selected]
    // Quick changes work on the chosen version; the first try and "Try again" on the seller's words.
    const text =
      action === "first" || action === "again"
        ? current.text
        : (chosen?.text ?? current.text)
    generate.ask(
      sheetRequestOf({
        action,
        destinationIds,
        emoji,
        intent: current.intent,
        original: current.text,
        providers,
        shown: all,
        text,
        tone,
      }),
      (result) => {
        if (action === "hashtags") {
          // Only tags came back: the chosen version keeps its words and gets the tags.
          setVariants((current) =>
            current.map((variant, index) =>
              index === selected
                ? {
                    ...variant,
                    text: result.hashtags.reduce(
                      (words, tag) =>
                        hasHashtag(words, tag)
                          ? words
                          : appendHashtag(words, tag),
                      variant.text,
                    ),
                  }
                : variant,
            ),
          )
          return
        }
        setSelected(0)
        setVariants(result.variants)
        shown.current = [
          ...new Set([...all, ...result.variants.map((item) => item.text)]),
        ]
      },
    )
  }

  const remember = (changes: Partial<WritingPreferences>) => {
    const next = { ...preferences, ...changes }
    setPreferences(next)
    saveWritingPreferences(workspaceId, next)
  }

  return {
    close: () => {
      setSession(null)
      shown.current = []
      setVariants([])
      setSelected(0)
      generate.reset()
    },
    emoji,
    error: generate.error,
    isPending: generate.isPending,
    /** The chip pressed in the composer: opens the sheet and makes its one call. */
    open: (intent: SheetIntent, text: string) => {
      const next = { intent, text }
      shown.current = []
      setVariants([])
      setSelected(0)
      setSession(next)
      run(next, "first", [])
    },
    quick: (action: SheetAction) => {
      if (session) {
        run(session, action, shown.current)
      }
    },
    /** "Try again" after a failure repeats what failed. */
    retry: () => {
      if (session) {
        run(session, lastAction, shown.current)
      }
    },
    remember,
    variants,
    select: setSelected,
    selected,
    session,
    tone,
  }
}
