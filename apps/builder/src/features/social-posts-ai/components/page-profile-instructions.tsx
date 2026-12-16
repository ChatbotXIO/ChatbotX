"use client"

import {
  PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH,
  PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { PlusIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { useUpdatePageProfile } from "../hooks/use-page-profile"
import { usePostsAiErrorMessage } from "../hooks/use-posts-ai-error-message"
import { showUndoToast } from "../lib/undo-toast"
import { SelfServeButton } from "./self-serve-button"

type InstructionsProps = {
  destinationId: string
  instructions: readonly string[]
  readOnly: boolean
  workspaceId: string
}

/**
 * "You told the AI": the seller's standing notes. Removing one asks nothing
 * (one line of text) and offers Undo, which puts that note back into the list
 * as it is by then (notes added since stay); the server takes the whole list
 * each time.
 */
export const PageProfileInstructions = ({
  destinationId,
  instructions,
  readOnly,
  workspaceId,
}: InstructionsProps) => {
  const t = useTranslations()
  const errorMessage = usePostsAiErrorMessage()
  const update = useUpdatePageProfile()
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState("")
  // The list as last read: Undo runs later, after other changes may have landed.
  const latest = useRef(instructions)
  latest.current = instructions

  const save = (next: readonly string[], onSuccess?: () => void) =>
    update.mutate(
      { destinationId, instructions: [...next], workspaceId },
      { onSuccess },
    )

  /**
   * Puts one removed note back where it was, into the current list. A list
   * that still shows it (not read again since the removal) is sent as it is.
   */
  const restore = (note: string, index: number) => {
    const current = latest.current
    save(
      current.includes(note)
        ? current
        : [...current.slice(0, index), note, ...current.slice(index)],
    )
  }

  const remove = (note: string, index: number) => {
    save(
      instructions.filter((_, at) => at !== index),
      () =>
        showUndoToast({
          message: t("socialPostsAi.pageProfile.instructionRemoved"),
          onUndo: () => restore(note, index),
          undoLabel: t("actions.undo"),
        }),
    )
  }

  const add = () => {
    const note = draft.trim()
    if (!note) {
      return
    }
    // The same note twice adds nothing.
    if (instructions.includes(note)) {
      setDraft("")
      setAdding(false)
      return
    }
    save([...instructions, note], () => {
      setDraft("")
      setAdding(false)
    })
  }

  const canAdd =
    !readOnly &&
    instructions.length < PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS

  return (
    <section className="space-y-2 rounded-xl bg-primary/10 px-3.5 py-3">
      <h2 className="font-semibold text-primary text-xs uppercase tracking-wider">
        {t("socialPostsAi.pageProfile.instructionsTitle")}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {instructions.map((note, index) => (
          <li
            className="flex min-h-8 pointer-coarse:min-h-11 items-center gap-1 rounded-full border bg-card ps-3 pe-1 font-medium text-[13px]"
            key={note}
          >
            {note}
            <Button
              aria-label={t("socialPostsAi.pageProfile.instructionRemove", {
                text: note,
              })}
              className="size-11 rounded-full"
              disabled={readOnly || update.isPending}
              onClick={() => remove(note, index)}
              type="button"
              variant="ghost"
            >
              <XIcon aria-hidden />
            </Button>
          </li>
        ))}
        {canAdd && !adding ? (
          <li>
            <SelfServeButton
              className="flex-none rounded-full"
              onClick={() => {
                update.reset()
                setAdding(true)
              }}
            >
              <PlusIcon aria-hidden />
              {t("socialPostsAi.pageProfile.instructionAdd")}
            </SelfServeButton>
          </li>
        ) : null}
      </ul>
      {adding ? (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            add()
          }}
        >
          <Input
            aria-label={t("socialPostsAi.pageProfile.instructionAdd")}
            autoFocus
            className="min-h-8 pointer-coarse:min-h-11 flex-1 rounded-xl bg-card"
            disabled={update.isPending}
            maxLength={PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("socialPostsAi.pageProfile.instructionPlaceholder")}
            value={draft}
          />
          <Button
            className="pointer-coarse:min-h-11"
            disabled={update.isPending || !draft.trim()}
            type="submit"
          >
            {t("actions.save")}
          </Button>
        </form>
      ) : null}
      {update.isError ? (
        <p className="text-destructive text-xs" role="alert">
          {errorMessage(errorCodeOf(update.error))}
        </p>
      ) : null}
    </section>
  )
}
