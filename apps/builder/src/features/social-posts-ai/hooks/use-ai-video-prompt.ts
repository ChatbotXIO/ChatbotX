"use client"

import { useMutation } from "@tanstack/react-query"
import { useRef, useState } from "react"
import { orpc } from "@/lib/orpc/query"

/** What one request for the shot description asks for. */
type AiVideoPromptAsk = {
  /** The frame shape picked for the video; left out when a start photo sets it. */
  aspect: string | undefined
  hasStartImage: boolean
  text: string
}

/**
 * The shot description of an AI video (`writeVideoPrompt`, one text call),
 * owned by the FLOW (like the media jobs and `useCarouselSuggestion`), so
 * leaving the Video tab or the step and coming back keeps what the seller
 * edited, never asks the AI by itself, and a request still running keeps running.
 * - `ask`: the seller's "Write the shot description" press, or "Try again".
 * Nothing asks while a request is running, and an answer never replaces words
 * the seller already typed.
 */
export const useAiVideoPrompt = (
  workspaceId: string,
  /** The language the description is written in; `null`: the page's. */
  language: string | null,
) => {
  const [prompt, setPrompt] = useState("")
  const edited = useRef(false)
  const request = useMutation(
    orpc.socialPostsAiAPIs.privateWriteVideoPromptAPI.mutationOptions({
      onSuccess: (result) => {
        if (!edited.current) {
          setPrompt(result.prompt)
        }
      },
    }),
  )
  const ask = (next: AiVideoPromptAsk) => {
    if (request.isPending) {
      return
    }
    if (prompt === "") {
      // The seller asks for words to fill an empty box, even after typing and clearing it.
      edited.current = false
    }
    request.mutate({
      aspect: next.aspect,
      hasStartImage: next.hasStartImage,
      idempotencyKey: crypto.randomUUID(),
      language: language ?? undefined,
      text: next.text,
      workspaceId,
    })
  }
  return {
    ask,
    /** The seller typed: a late answer from the AI must not replace it. */
    edit: (value: string) => {
      edited.current = true
      setPrompt(value)
    },
    /** Why the last request failed, until the next one starts. */
    error: request.error,
    isPending: request.isPending,
    prompt,
  }
}

export type AiVideoPrompt = ReturnType<typeof useAiVideoPrompt>
