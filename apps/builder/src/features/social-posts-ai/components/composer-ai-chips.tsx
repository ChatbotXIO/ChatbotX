"use client"

import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { useTranslations } from "next-intl"
import { useRef } from "react"
import type { ComposerState } from "@/features/social-posts/lib/composer-state"
import { type SheetVariant, useAiSheetRun } from "../hooks/use-ai-sheet-run"
import { useSignedWords } from "../hooks/use-signed-words"
import type { SheetIntent } from "../lib/ai-sheet-request"
import {
  applyRewrite,
  draftTextSignature,
  hasOwnText,
  providersOfState,
  restoreTexts,
} from "../lib/prompt-draft"
import { showUndoToast } from "../lib/undo-toast"
import { AiChip } from "./ai-chip"
import { AiSheet } from "./ai-sheet"
import { useConnectAiGate } from "./connect-ai-dialog"

/**
 * Under the content box once there is text: "Write it better", "Change the
 * opening" and, from two networks, "Adjust per channel". A press opens the AI
 * sheet and makes its one call; the post changes only on "Use this version".
 */
export const ComposerAiChips = ({
  aiFilled,
  destinationProviders,
  disabled,
  language,
  onAiFilled,
  onChange,
  state,
  workspaceId,
}: {
  /** Whether the text is already marked as AI-written: "Undo" puts this back. */
  aiFilled: boolean
  destinationProviders: ReadonlyMap<string, SocialProvider>
  disabled: boolean
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  /** AI words may hold `[NAME]` gaps to ask about. */
  onAiFilled: (filled: boolean) => void
  onChange: (changes: Partial<ComposerState>) => void
  state: ComposerState
  workspaceId: string
}) => {
  const t = useTranslations()
  const latest = useRef(state)
  latest.current = state
  const providerOf = (id: string) => destinationProviders.get(id)
  const destinationIds = state.targets.map((target) => target.destinationId)
  const providers = providersOfState(state, providerOf)
  // One text per network is only worth asking for when there are two networks.
  const canAdjustPerChannel = providers.length >= 2
  const run = useAiSheetRun({
    destinationIds,
    language,
    providers,
    workspaceId,
  })
  const gate = useConnectAiGate(workspaceId)
  const open = (intent: SheetIntent) => gate.run(() => run.open(intent, words))
  const { sign, words } = useSignedWords(workspaceId, state.text)
  const signature = useRef("")
  if (run.session === null) {
    signature.current = draftTextSignature(state)
  }

  const use = (variants: SheetVariant[]) => {
    const before = latest.current
    const filledBefore = aiFilled
    const next = applyRewrite(
      before,
      variants.map((variant) => ({ ...variant, text: sign(variant.text) })),
      providerOf,
    )
    onChange({ targets: next.targets, text: next.text })
    onAiFilled(true)
    run.close()
    showUndoToast({
      message: t("socialPostsAi.sheet.applied"),
      onUndo: () => {
        const restored = restoreTexts(latest.current, before)
        onChange({ targets: restored.targets, text: restored.text })
        onAiFilled(filledBefore)
      },
      undoLabel: t("actions.undo"),
    })
  }

  return (
    <>
      {words && gate.isReady && !disabled ? (
        <div className="flex flex-wrap gap-2">
          <AiChip icon onClick={() => open("better")}>
            {t("socialPostsAi.chips.better")}
          </AiChip>
          <AiChip onClick={() => open("opening")}>
            {t("socialPostsAi.chips.opening")}
          </AiChip>
          {canAdjustPerChannel ? (
            <AiChip onClick={() => open("perChannel")}>
              {t("socialPostsAi.chips.perChannel")}
            </AiChip>
          ) : null}
        </div>
      ) : null}
      {gate.dialog}
      <AiSheet
        onUse={use}
        replacesOwnText={hasOwnText(state)}
        run={run}
        stale={draftTextSignature(state) !== signature.current}
        workspaceId={workspaceId}
      />
    </>
  )
}
