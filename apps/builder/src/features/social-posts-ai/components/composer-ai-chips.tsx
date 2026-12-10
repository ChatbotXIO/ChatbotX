"use client"

import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { useTranslations } from "next-intl"
import { useRef } from "react"
import type { ComposerState } from "@/features/social-posts/lib/composer-state"
import { useAiChoices } from "../hooks/use-ai-choices"
import { type SheetVariant, useAiSheetRun } from "../hooks/use-ai-sheet-run"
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
  const canWrite = Boolean(useAiChoices(workspaceId).data?.write.current)
  const text = state.text.trim()
  const signature = useRef("")
  if (run.session === null) {
    signature.current = draftTextSignature(state)
  }

  const use = (variants: SheetVariant[]) => {
    const before = latest.current
    const filledBefore = aiFilled
    const next = applyRewrite(before, variants, providerOf)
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
      {text && canWrite && !disabled ? (
        <div className="flex flex-wrap gap-2">
          <AiChip icon onClick={() => run.open("better", text)}>
            {t("socialPostsAi.chips.better")}
          </AiChip>
          <AiChip onClick={() => run.open("opening", text)}>
            {t("socialPostsAi.chips.opening")}
          </AiChip>
          {canAdjustPerChannel ? (
            <AiChip onClick={() => run.open("perChannel", text)}>
              {t("socialPostsAi.chips.perChannel")}
            </AiChip>
          ) : null}
        </div>
      ) : null}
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
