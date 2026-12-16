"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon, QuoteIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { useAiErrorToast } from "../hooks/use-ai-error-toast"
import { isSettledFailure } from "../lib/client-error"

const MAX_OPENING_CHARS = 300

/**
 * The optional opening step of the quick prompt: nothing is asked until the
 * seller presses "Choose an opening" (one paid call); then three lines to pick
 * from, a line of their own, or skip. The parent remounts it (by `key`) when
 * the sentence changes, so lines for an old sentence never linger.
 */
export const PromptOpeningPicker = ({
  destinationId,
  disabled,
  language,
  onChange,
  prompt,
  value,
  workspaceId,
}: {
  /** The first selected page: its profile guides the lines. */
  destinationId: string | undefined
  disabled: boolean
  language: string | null
  onChange: (opening: string | null) => void
  prompt: string
  value: string | null
  workspaceId: string
}) => {
  const t = useTranslations()
  const showAiError = useAiErrorToast(workspaceId)
  const [openings, setOpenings] = useState<string[]>([])
  const [shown, setShown] = useState<string[]>([])
  const [own, setOwn] = useState("")
  // One key per distinct request, so a double press never pays twice.
  const attempt = useRef<{ key: string; signature: string } | null>(null)
  const suggest = useMutation(
    orpc.socialPostsAiAPIs.privateSuggestOpeningsAPI.mutationOptions({
      onError: (error) => {
        if (isSettledFailure(error)) {
          attempt.current = null
        }
        showAiError(error)
      },
      onSuccess: (result) => setOpenings(result.openings),
    }),
  )
  const sentence = prompt.trim()
  const ask = (previous: string[]) => {
    const signature = JSON.stringify([
      sentence,
      destinationId,
      language,
      previous,
    ])
    if (attempt.current?.signature !== signature) {
      attempt.current = { key: crypto.randomUUID(), signature }
    }
    setShown(previous)
    suggest.mutate({
      destination: destinationId,
      idempotencyKey: attempt.current.key,
      language: language ?? undefined,
      previous: previous.length > 0 ? previous : undefined,
      prompt: sentence,
      workspaceId,
    })
  }

  if (value) {
    return (
      <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
        <QuoteIcon aria-hidden className="size-4 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          {t("socialPostsAi.prompt.openingChosen", { opening: value })}
        </span>
        <Button
          disabled={disabled}
          onClick={() => onChange(null)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("socialPostsAi.prompt.openingChange")}
        </Button>
      </div>
    )
  }

  if (openings.length === 0) {
    return (
      <Button
        disabled={disabled || !sentence || suggest.isPending}
        onClick={() => ask([])}
        size="sm"
        type="button"
        variant="outline"
      >
        {suggest.isPending ? (
          <Loader2Icon aria-hidden className="animate-spin" />
        ) : (
          <QuoteIcon aria-hidden />
        )}
        {t("socialPostsAi.prompt.chooseOpening")}
      </Button>
    )
  }

  const ownLine = own.trim()
  return (
    <fieldset className="w-full space-y-2 rounded-lg border p-3">
      <legend className="px-1 font-medium text-sm">
        {t("socialPostsAi.prompt.openingsTitle")}
      </legend>
      <div className="grid gap-2">
        {openings.map((opening) => (
          <Button
            className="h-auto justify-start whitespace-normal py-2 text-left font-normal"
            disabled={disabled}
            key={opening}
            onClick={() => onChange(opening)}
            type="button"
            variant="outline"
          >
            {opening}
          </Button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (ownLine) {
            onChange(ownLine)
          }
        }}
      >
        <Input
          aria-label={t("socialPostsAi.prompt.openingOwn")}
          className="h-8"
          disabled={disabled}
          maxLength={MAX_OPENING_CHARS}
          onChange={(event) => setOwn(event.target.value)}
          placeholder={t("socialPostsAi.prompt.openingOwn")}
          value={own}
        />
        <Button
          disabled={disabled || !ownLine}
          size="sm"
          type="submit"
          variant="outline"
        >
          {t("socialPostsAi.prompt.openingUse")}
        </Button>
      </form>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={disabled || suggest.isPending}
          onClick={() => ask([...shown, ...openings])}
          size="sm"
          type="button"
          variant="ghost"
        >
          {suggest.isPending ? (
            <Loader2Icon aria-hidden className="animate-spin" />
          ) : null}
          {t("socialPostsAi.prompt.openingsMore")}
        </Button>
        <Button
          disabled={disabled}
          onClick={() => setOpenings([])}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("socialPostsAi.prompt.openingSkip")}
        </Button>
      </div>
    </fieldset>
  )
}
