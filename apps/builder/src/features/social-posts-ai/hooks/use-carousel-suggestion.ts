"use client"

import type { CarouselKind } from "@chatbotx.io/database/partials"
import { useMutation } from "@tanstack/react-query"
import { useRef } from "react"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import { type CarouselDraft, draftOfSuggestion } from "../lib/carousel-slides"

/** What one request to the AI asks for. */
type CarouselAsk = {
  destination?: string
  kind?: CarouselKind
  photoCount: number
  /** The pictures the slides start with, as they were when the seller pressed. */
  pictures: readonly ComposerMedia[]
  text: string
}

/**
 * The AI's slides for the post's words (`suggestCarousel`, a paid call).
 *
 * It is owned by the FLOW (like the media jobs), not by the Carousel tab, so
 * leaving the tab and coming back never asks again: a request still running
 * keeps running and the tab shows "writing", a failure stays until the seller
 * presses "Try again", and the answer is applied wherever the seller is, as
 * long as the flow is open.
 * - `ask`: the seller's own action ("Write the slides", another kind, "Try
 *   again"); the AI is never asked by itself. Each one is a new request with
 *   a key of its own: the server remembers an answer, a failure too, for ten
 *   minutes under its key, so a retry needs a fresh one.
 * Nothing asks while a request is running.
 */
export const useCarouselSuggestion = (props: {
  /** The language the slides are written in; `null`: the page's. */
  language: string | null
  /** Gets the suggestion as an editable carousel. */
  onSuggested: (draft: CarouselDraft) => void
  workspaceId: string
}) => {
  const { language, onSuggested, workspaceId } = props
  const onSuggestedRef = useRef(onSuggested)
  onSuggestedRef.current = onSuggested
  const pictures = useRef<readonly ComposerMedia[]>([])
  const text = useRef("")
  const request = useMutation(
    orpc.socialPostsAiAPIs.privateSuggestCarouselAPI.mutationOptions({
      onSuccess: (result) =>
        onSuggestedRef.current(
          draftOfSuggestion(result, pictures.current, text.current),
        ),
    }),
  )
  const ask = (next: CarouselAsk) => {
    if (request.isPending) {
      return
    }
    pictures.current = next.pictures
    text.current = next.text
    request.mutate({
      destination: next.destination,
      idempotencyKey: crypto.randomUUID(),
      kind: next.kind,
      language: language ?? undefined,
      photoCount: next.photoCount,
      text: next.text,
      workspaceId,
    })
  }
  return {
    ask,
    error: request.error,
    isPending: request.isPending,
  }
}

export type CarouselSuggestion = ReturnType<typeof useCarouselSuggestion>
