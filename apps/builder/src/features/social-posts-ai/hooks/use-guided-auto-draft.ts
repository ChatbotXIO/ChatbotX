"use client"

import type { PostLength } from "@chatbotx.io/utils/post-format"
import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { type Dispatch, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { client } from "@/lib/orpc/orpc"
import type { GuidedFlowAction } from "../lib/guided-flow-state"
import { useSignatures } from "./use-signed-words"

type AutoDraftInput = Parameters<
  typeof client.socialPostsAiAPIs.privateAutoDraftAPI
>[0]

/**
 * "Choose for me": the AI picks the idea, writes the post and chooses the
 * media and the time, and the flow lands on the review.
 * - `stop` aborts the request: the server then stops asking the AI and, when
 *   nothing was paid yet, forgets the attempt. After a stop, and on "Try
 *   again" (`chooseForMe(true)`), the next run asks with a new key, because
 *   the earlier request may still be running on the server.
 * - Leaving the page or closing the flow ends the request too.
 */
export const useGuidedAutoDraft = ({
  destinationIds,
  dispatch,
  language,
  length,
  workspaceId,
}: {
  destinationIds: string[]
  dispatch: Dispatch<GuidedFlowAction>
  /** The language the seller picked; `null`: the page's. */
  language: string | null
  /** The post style the seller picked; `null`: each network's usual length. */
  length: PostLength | null
  workspaceId: string
}) => {
  const t = useTranslations()
  const { signNew } = useSignatures(workspaceId)
  const [working, setWorking] = useState<"idle" | "running" | "failed">("idle")
  const stopped = useRef(false)
  const abort = useRef<AbortController | null>(null)
  const freshAfterStop = useRef(false)
  const autoDraft = useMutation({
    // Its own call so "Stop" can abort the request.
    mutationFn: (input: AutoDraftInput) => {
      abort.current = new AbortController()
      return client.socialPostsAiAPIs.privateAutoDraftAPI(input, {
        signal: abort.current.signal,
      })
    },
    onError: () => {
      if (!stopped.current) {
        setWorking("failed")
      }
    },
    onSuccess: (result) => {
      if (stopped.current) {
        return
      }
      setWorking("idle")
      // Nothing to build a post from: the seller is told to say what the
      // page sells, or to pick an idea, instead of the press doing nothing.
      if (result.needsBusinessDescription) {
        toast.info(t("socialPostsAi.guided.step1.needsAboutFirst"))
      } else {
        dispatch({
          result: {
            ...result,
            variants: result.variants.map((variant) => ({
              ...variant,
              text: signNew(variant.text),
            })),
          },
          type: "chooseForMe",
        })
      }
    },
  })
  useEffect(() => () => abort.current?.abort(), [])
  return {
    chooseForMe: (fresh = false) => {
      stopped.current = false
      setWorking("running")
      autoDraft.mutate({
        destinations: destinationIds,
        format: length ?? undefined,
        idempotencyKey:
          fresh || freshAfterStop.current ? crypto.randomUUID() : undefined,
        language: language ?? undefined,
        workspaceId,
      })
    },
    error: autoDraft.error,
    stop: () => {
      stopped.current = true
      freshAfterStop.current = true
      abort.current?.abort()
      setWorking("idle")
    },
    working,
  }
}
