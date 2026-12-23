"use client"

import { useMutation } from "@tanstack/react-query"
import type { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import type {
  generatePostTextFields,
  generatePostTextResource,
} from "../schema"

export type PostTextRequest = Omit<
  z.input<typeof generatePostTextFields>,
  "idempotencyKey"
>

type PostTextResult = z.output<typeof generatePostTextResource>

/**
 * The one way the Posts screens write text with AI: one `generate` call per
 * press. Every call, a retry after a failure included, sends a fresh
 * `idempotencyKey` (the seller asked again on purpose). A failure is `error`
 * for the caller to show in place, or goes to `onError` (a toast).
 */
export const usePostTextCall = (
  workspaceId: string,
  {
    language,
    onError,
  }: {
    /** The language the post is written in; `null` or none: the page's. */
    language?: string | null
    onError?: (error: unknown) => void
  } = {},
) => {
  const mutation = useMutation(
    orpc.socialPostsAiAPIs.privateGeneratePostTextAPI.mutationOptions({
      onError,
    }),
  )
  return {
    /** Asks once; `onResult` gets the answer. */
    ask: (
      request: PostTextRequest,
      onResult: (result: PostTextResult) => void,
    ) => {
      if (mutation.isPending) {
        return
      }
      mutation.mutate(
        {
          ...request,
          idempotencyKey: crypto.randomUUID(),
          language: language ?? request.language,
          workspaceId,
        },
        { onSuccess: onResult },
      )
    },
    error: mutation.isError ? mutation.error : null,
    isPending: mutation.isPending,
    reset: mutation.reset,
  }
}
