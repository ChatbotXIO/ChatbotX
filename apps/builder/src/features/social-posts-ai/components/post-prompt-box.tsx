"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import {
  DEFAULT_THREAD_PIECES,
  type PostFormat,
  takesThreadParts,
} from "@chatbotx.io/utils/post-format"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, SparklesIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useId, useRef, useState } from "react"
import { DestinationPicker } from "@/features/social-posts/components/destination-picker"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import {
  flattenDestinations,
  isDestinationSelectable,
} from "@/features/social-posts/lib/publish-destination-options"
import { socialPostListQueryKeys } from "@/features/social-posts/lib/social-post-query-keys"
import { orpc } from "@/lib/orpc/query"
import { useAiErrorToast } from "../hooks/use-ai-error-toast"
import { useAiStatus } from "../hooks/use-ai-status"
import { useAutoPickLanguage } from "../hooks/use-auto-pick-language"
import { useDefaultDestinations } from "../hooks/use-default-destinations"
import { isSettledFailure } from "../lib/client-error"
import { aiSettingsPath } from "../lib/integrations-path"
import { MAX_AI_INPUT_CHARS } from "../lib/limits"
import { readTypedPrompt, rememberTypedPrompt } from "../lib/prompt-draft"
import { IdeaCards } from "./idea-cards"
import { InProgressDrafts } from "./in-progress-drafts"
import { LoadError } from "./load-error"
import { NoDestinationCard } from "./no-destination-card"
import { PostFormatChips } from "./post-format-chips"
import { PostLanguageChips } from "./post-language-chips"
import { PromptOpeningPicker } from "./prompt-opening-picker"
import { type ChosenResearch, PromptResearch } from "./prompt-research"
import { SetupCard } from "./setup-card"

/** The most ideas shown under the box: more would bury the one button that matters. */
const MAX_SUGGESTIONS = 2

/**
 * The creation screen's quick way, in one card: the sentence (with up to two
 * suggestions), the pages to post to, and the one primary button. The other
 * ways (step by step, writing it myself) are in the page's switch above. Nothing
 * here says which AI or model is used.
 */
/** Nothing typed and the page has too little for the AI to choose a topic: the seller types one (retrying would answer the same). */
const NEEDS_TOPIC_CODE = "needsBusinessDescription"

export const PostPromptBox = ({
  readOnly = false,
  workspaceId,
}: {
  /** The workspace is blocked (trial or limit): looking is allowed, creating is not. */
  readOnly?: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const router = useRouter()
  const queryClient = useQueryClient()
  const destinations = usePublishDestinations(workspaceId)
  const status = useAiStatus(workspaceId)
  const [prompt, setPrompt] = useState("")
  // Restored after mount (the server render has no storage): coming back from
  // connecting a page or an AI keeps what was typed.
  useEffect(() => {
    setPrompt(readTypedPrompt(workspaceId))
  }, [workspaceId])
  // `null` is the page's own language: nothing is sent.
  const [language, setLanguage] = useState<string | null>(null)
  useAutoPickLanguage(prompt, setLanguage)
  // The opening the seller chose for this sentence; a new sentence clears it.
  const [opening, setOpening] = useState<string | null>(null)
  // The web findings the seller kept for this sentence; a new sentence clears them.
  const [research, setResearch] = useState<ChosenResearch | null>(null)
  const edit = (value: string) => {
    setOpening(null)
    setResearch(null)
    setPrompt(value)
    rememberTypedPrompt(workspaceId, value)
  }

  const groups = destinations.data?.items ?? []
  const defaults = useDefaultDestinations(workspaceId)
  const ready = flattenDestinations(groups).filter(isDestinationSelectable)
  // Until the seller picks, the pages are the shared default.
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null)
  const defaultIds = new Set(defaults.ids)
  const selected = picked ?? defaultIds
  // A thread is offered only when a selected page publishes thread parts.
  const threadAvailable = flattenDestinations(groups).some(
    (destination) =>
      selected.has(destination.id) && takesThreadParts(destination.provider),
  )
  // `null`: the AI chooses the length (nothing is sent).
  const [chosenFormat, setChosenFormat] = useState<PostFormat | null>(null)
  const [pieces, setPieces] = useState(DEFAULT_THREAD_PIECES)
  const format =
    chosenFormat === "thread" && !threadAvailable ? null : chosenFormat
  const toggle = (destinationId: string) => {
    // From the latest value: a saved set of pages toggles several at once.
    setPicked((current) => {
      const next = new Set(current ?? defaultIds)
      if (!next.delete(destinationId)) {
        next.add(destinationId)
      }
      return next
    })
  }

  const guidedPath = `/space/${workspaceId}/posts/create?mode=guided`
  const canWrite = status.data?.ai.canWrite === true
  const canDraw = status.data?.ai.canDrawImages === true
  // A paid AI image only when the seller asks: off by default (a product's
  // own image is still attached, free).
  const [drawImage, setDrawImage] = useState(false)
  const drawImageId = useId()
  const hasDestination = flattenDestinations(groups).length > 0
  const canSuggest = canWrite && ready.length > 0 && !readOnly

  // One key per press, kept while the same sentence and pages are retried, so a
  // lost answer or a second press never makes a second post.
  const attempt = useRef<{ key: string; signature: string } | null>(null)
  const showAiError = useAiErrorToast(workspaceId, {
    [NEEDS_TOPIC_CODE]: t("socialPostsAi.prompt.needsTopic"),
  })
  const create = useMutation(
    orpc.socialPostsAiAPIs.privateCreateDraftPostAPI.mutationOptions({
      // "Create post" is right there to press again: the toast only says why.
      onError: (error) => {
        if (isSettledFailure(error)) {
          attempt.current = null
        }
        showAiError(error)
      },
      onSuccess: async (result) => {
        attempt.current = null
        // The server keeps the sentence, product and image job with the draft (`aiStudio`).
        rememberTypedPrompt(workspaceId, "")
        await Promise.all(
          socialPostListQueryKeys().map((queryKey) =>
            queryClient.invalidateQueries({ queryKey }),
          ),
        )
        router.push(`/space/${workspaceId}/posts/${result.socialPostId}/edit`)
      },
    }),
  )
  const run = () => {
    if (create.isPending) {
      return
    }
    const sentence = prompt.trim()
    const destinationIds = [...selected].sort()
    const media = canDraw && drawImage ? "auto" : "product"
    const chosenOpening = sentence && opening ? opening : undefined
    // A length needs a sentence; without one the AI chooses the topic and its length.
    const sentFormat = sentence && format ? format : undefined
    const threadPieces = sentFormat === "thread" ? pieces : undefined
    const sentResearch = sentence && research ? research : undefined
    const signature = JSON.stringify([
      sentence,
      destinationIds,
      language,
      media,
      chosenOpening,
      sentFormat,
      threadPieces,
      sentResearch,
    ])
    if (attempt.current?.signature !== signature) {
      attempt.current = { key: crypto.randomUUID(), signature }
    }
    create.mutate({
      destinations: destinationIds,
      format: sentFormat,
      idempotencyKey: attempt.current.key,
      language: language ?? undefined,
      media,
      opening: chosenOpening,
      prompt: sentence || undefined,
      researchId: sentResearch?.researchId,
      sourceIds: sentResearch?.sourceIds,
      threadPieces,
      workspaceId,
    })
  }

  const guided = (
    <InProgressDrafts
      onContinue={(socialPostId) =>
        router.push(`${guidedPath}&resume=${socialPostId}`)
      }
      readOnly={readOnly}
      workspaceId={workspaceId}
    />
  )

  if (destinations.isPending || status.isPending || defaults.isPending) {
    return (
      <section aria-busy className="space-y-3">
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-11 w-full rounded-xl" />
      </section>
    )
  }
  if (destinations.isError || status.isError || defaults.isError) {
    return (
      <LoadError
        onRetry={() => {
          destinations.refetch()
          status.refetch()
          defaults.refetch()
        }}
      />
    )
  }
  if (!canWrite) {
    return (
      <div className="space-y-3">
        <SetupCard
          actions={
            <>
              <Link
                className={buttonVariants({ size: "sm", variant: "outline" })}
                href={aiSettingsPath(workspaceId)}
              >
                {t("socialPostsAi.prompt.connectAi")}
              </Link>
              <Link
                className={buttonVariants({ size: "sm", variant: "ghost" })}
                href={`/space/${workspaceId}/posts/create?mode=write`}
              >
                {t("socialPostsAi.prompt.writeMyself")}
              </Link>
            </>
          }
          title={t("socialPostsAi.prompt.noAi")}
        />
        {guided}
      </div>
    )
  }
  if (!hasDestination) {
    return (
      <div className="space-y-3">
        <NoDestinationCard workspaceId={workspaceId} />
        {guided}
      </div>
    )
  }

  const nothingSelected = selected.size === 0
  const buttonLabel = (() => {
    if (create.isPending) {
      return t("socialPostsAi.prompt.preparing")
    }
    return nothingSelected
      ? t("socialPostsAi.prompt.selectOne")
      : t("socialPostsAi.prompt.create")
  })()

  return (
    <section className="space-y-5">
      <DestinationPicker
        disabled={create.isPending || readOnly}
        groups={groups}
        onToggle={toggle}
        scrollRows
        selectedIds={selected}
        workspaceId={workspaceId}
      />
      <PostLanguageChips
        destinationId={[...selected][0]}
        disabled={create.isPending || readOnly}
        onChange={(next) => {
          setLanguage(next)
        }}
        value={language}
        workspaceId={workspaceId}
      />
      <PostFormatChips
        disabled={create.isPending || readOnly}
        onChange={(next) => {
          setChosenFormat(next)
        }}
        onPiecesChange={(next) => {
          setPieces(next)
        }}
        pieces={pieces}
        threadAvailable={threadAvailable}
        value={format}
      />
      <div className="space-y-2">
        <Textarea
          aria-label={t("socialPostsAi.prompt.boxLabel")}
          className="min-h-28 resize-none bg-card px-3.5 py-3 text-[15px] leading-normal"
          disabled={create.isPending || readOnly}
          maxLength={MAX_AI_INPUT_CHARS}
          onChange={(event) => edit(event.target.value)}
          placeholder={t("socialPostsAi.prompt.placeholder")}
          value={prompt}
        />
        {canSuggest ? (
          // Help with the words: side by side, each opening its answer below.
          <div className="flex flex-wrap items-start gap-2">
            {/* Ideas build on the sentence: none for an empty box. A new
                sentence, page or language needs a new press (a paid call). */}
            {prompt.trim() ? (
              <IdeaCards
                count={MAX_SUGGESTIONS}
                destinationId={[...selected][0]}
                disabled={create.isPending}
                from={prompt.trim()}
                key={JSON.stringify([
                  prompt.trim(),
                  [...selected][0] ?? null,
                  language ?? null,
                ])}
                language={language}
                onPick={(idea) => edit(idea.title)}
                workspaceId={workspaceId}
              />
            ) : null}
            <PromptOpeningPicker
              destinationId={[...selected][0]}
              disabled={create.isPending}
              key={`opening:${prompt.trim()}`}
              language={language}
              onChange={(next) => {
                setOpening(next)
              }}
              prompt={prompt}
              value={opening}
              workspaceId={workspaceId}
            />
          </div>
        ) : null}
      </div>
      {/* What "Create post" also does: together, above its button. */}
      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3">
        {canSuggest && status.data.ai.canSearchWeb ? (
          <PromptResearch
            destinationId={[...selected][0]}
            disabled={create.isPending}
            key={`research:${prompt.trim()}`}
            language={language}
            onChange={(next) => {
              setResearch(next)
            }}
            prompt={prompt}
            workspaceId={workspaceId}
          />
        ) : null}
        {canDraw ? (
          <div className="flex items-center gap-2">
            <Checkbox
              checked={drawImage}
              disabled={create.isPending || readOnly}
              id={drawImageId}
              onCheckedChange={(checked) => {
                setDrawImage(checked === true)
              }}
            />
            <Label className="font-normal text-sm" htmlFor={drawImageId}>
              {t("socialPostsAi.prompt.drawImage")}
            </Label>
          </div>
        ) : null}
      </div>
      <p className="text-center text-muted-foreground text-xs">
        {t("socialPostsAi.prompt.aiCostNote")}
      </p>
      {/* The one primary action of the card, centred under the box. */}
      <div className="flex justify-center">
        <Button
          aria-busy={create.isPending}
          disabled={create.isPending || nothingSelected || readOnly}
          onClick={run}
          size="sm"
          type="button"
        >
          {create.isPending ? (
            <Loader2Icon aria-hidden className="animate-spin" />
          ) : (
            <SparklesIcon aria-hidden />
          )}
          {buttonLabel}
        </Button>
      </div>
      {guided}
    </section>
  )
}
