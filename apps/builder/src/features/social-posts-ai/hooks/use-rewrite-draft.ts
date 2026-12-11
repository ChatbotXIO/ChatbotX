"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import type { ComposerState } from "@/features/social-posts/lib/composer-state"
import {
  applyRewrite,
  draftTextSignature,
  providersOfState,
  restoreTexts,
  rewriteRequestOf,
  withShownVersions,
} from "../lib/prompt-draft"
import { showUndoToast } from "../lib/undo-toast"
import { useAiErrorToast } from "./use-ai-error-toast"
import { usePostTextCall } from "./use-post-text-call"

/**
 * "Rewrite" of a post written from one sentence: the current text rewritten
 * into a different version for every destination, sent with the versions shown
 * so far so the AI does not repeat them. An "Undo" toast puts the old words
 * back. When the seller has typed over what the AI wrote, or types while the
 * rewrite runs, `confirming` asks before the new version replaces it.
 */
export const useRewriteDraft = (props: {
  apply: (next: ComposerState) => void
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  providerOf: (destinationId: string) => SocialProvider | undefined
  state: ComposerState
  workspaceId: string
}) => {
  const { apply, language, providerOf, workspaceId } = props
  const t = useTranslations()
  const latest = useRef(props.state)
  latest.current = props.state
  // The text as the AI left it, to tell the seller's own edits from it.
  const baseline = useRef(draftTextSignature(props.state))
  const shown = useRef<string[]>([])
  // Waiting for the seller to say yes: a rewrite not yet asked, or one whose answer arrived after an edit.
  const [waiting, setWaiting] = useState<
    { kind: "ask" } | { kind: "answer"; apply: () => void } | null
  >(null)

  const generate = usePostTextCall(workspaceId, {
    language,
    onError: useAiErrorToast(workspaceId),
  })

  const run = () => {
    if (generate.isPending) {
      return
    }
    const before = latest.current
    const beforeBaseline = baseline.current
    const previous = withShownVersions(shown.current, before)
    const providers = providersOfState(before, providerOf)
    generate.ask(
      rewriteRequestOf({
        destinationIds: before.targets.map((target) => target.destinationId),
        previous,
        providers,
        state: before,
      }),
      (result) => {
        const replace = () => {
          const next = applyRewrite(latest.current, result.variants, providerOf)
          shown.current = previous
          baseline.current = draftTextSignature(next)
          apply(next)
          showUndoToast({
            message: t("socialPostsAi.draft.rewritten"),
            onUndo: () => {
              const restored = restoreTexts(latest.current, before)
              baseline.current = beforeBaseline
              apply(restored)
            },
            undoLabel: t("actions.undo"),
          })
        }
        if (draftTextSignature(latest.current) === draftTextSignature(before)) {
          replace()
          return
        }
        setWaiting({ kind: "answer", apply: replace })
      },
    )
  }

  return {
    cancel: () => setWaiting(null),
    confirm: () => {
      const current = waiting
      setWaiting(null)
      if (current?.kind === "answer") {
        current.apply()
        return
      }
      run()
    },
    confirming: waiting !== null,
    isRewriting: generate.isPending,
    request: () => {
      if (draftTextSignature(latest.current) !== baseline.current) {
        setWaiting({ kind: "ask" })
        return
      }
      run()
    },
  }
}
