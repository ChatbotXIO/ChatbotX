"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { ORPCError } from "@orpc/client"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, SparklesIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { connectTabPath } from "@/features/social-accounts/lib/connect-route"
import { DestinationPicker } from "@/features/social-posts/components/destination-picker"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import {
  flattenDestinations,
  isDestinationSelectable,
} from "@/features/social-posts/lib/publish-destination-options"
import { socialPostListQueryKeys } from "@/features/social-posts/lib/social-post-query-keys"
import { orpc } from "@/lib/orpc/query"
import { useAutoPickLanguage } from "../hooks/use-auto-pick-language"
import { useDefaultDestinations } from "../hooks/use-default-destinations"
import {
  AI_RECONNECT_CODE,
  usePostsAiErrorMessage,
} from "../hooks/use-posts-ai-error-message"
import { integrationsPath } from "../lib/integrations-path"
import { MAX_AI_INPUT_CHARS } from "../lib/limits"
import { readTypedPrompt, rememberTypedPrompt } from "../lib/prompt-draft"
import { IdeaCards } from "./idea-cards"
import { InProgressDrafts } from "./in-progress-drafts"
import { LoadError } from "./load-error"
import { PostLanguageChips } from "./post-language-chips"

/** The most ideas shown under the box: more would bury the one button that matters. */
const MAX_SUGGESTIONS = 2

const SetupCard = ({
  actions,
  title,
}: {
  actions: React.ReactNode
  title: string
}) => (
  <section className="space-y-3 rounded-xl border bg-card px-3.5 py-3">
    <p className="font-semibold text-[15px] leading-snug">{title}</p>
    <div className="flex flex-wrap gap-2">{actions}</div>
  </section>
)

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
  const errorMessage = usePostsAiErrorMessage()
  const destinations = usePublishDestinations(workspaceId)
  const status = useQuery(
    orpc.socialPostsAiAPIs.privateGetStatusAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  const [prompt, setPrompt] = useState("")
  // Restored after mount (the server render has no storage): coming back from
  // connecting a page or an AI keeps what was typed.
  useEffect(() => {
    setPrompt(readTypedPrompt(workspaceId))
  }, [workspaceId])
  // `null` is the page's own language: nothing is sent.
  const [language, setLanguage] = useState<string | null>(null)
  useAutoPickLanguage(prompt, setLanguage)
  const edit = (value: string) => {
    create.reset()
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
  const toggle = (destinationId: string) => {
    const next = new Set(selected)
    if (!next.delete(destinationId)) {
      next.add(destinationId)
    }
    create.reset()
    setPicked(next)
  }

  const guidedPath = `/space/${workspaceId}/posts/create?mode=guided`
  const canWrite = status.data?.ai.canWrite === true
  const hasDestination = flattenDestinations(groups).length > 0
  const canSuggest = canWrite && ready.length > 0 && !readOnly

  // One key per press, kept while the same sentence and pages are retried, so a
  // lost answer or a second press never makes a second post.
  const attempt = useRef<{ key: string; signature: string } | null>(null)
  const create = useMutation(
    orpc.socialPostsAiAPIs.privateCreateDraftPostAPI.mutationOptions({
      onError: async (error) => {
        // The AI was disconnected meanwhile: the page must say so, not retry.
        if (error instanceof ORPCError && error.code === "aiNotConnected") {
          await queryClient.invalidateQueries({
            queryKey: orpc.socialPostsAiAPIs.privateGetStatusAPI.key(),
          })
        }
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
    create.reset()
    const sentence = prompt.trim()
    const destinationIds = [...selected].sort()
    const signature = JSON.stringify([sentence, destinationIds, language])
    if (attempt.current?.signature !== signature) {
      attempt.current = { key: crypto.randomUUID(), signature }
    }
    create.mutate({
      destinations: destinationIds,
      idempotencyKey: attempt.current.key,
      language: language ?? undefined,
      prompt: sentence || undefined,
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
                className={buttonVariants({ size: "sm" })}
                href={integrationsPath(workspaceId)}
              >
                {t("socialPostsAi.prompt.connectAi")}
              </Link>
              <Link
                className={buttonVariants({ size: "sm", variant: "dashed" })}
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
        <SetupCard
          actions={
            <Link
              className={buttonVariants({ size: "sm" })}
              href={connectTabPath(workspaceId)}
            >
              {t("socialPostsAi.prompt.connectPage")}
            </Link>
          }
          title={t("socialPostsAi.prompt.noDestination")}
        />
        {guided}
      </div>
    )
  }

  const errorCode = errorCodeOf(create.error)
  // Retrying cannot help a missing topic: the seller types one instead.
  const errorAction = (() => {
    if (errorCode === NEEDS_TOPIC_CODE) {
      return null
    }
    if (errorCode === AI_RECONNECT_CODE) {
      return (
        <Link
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={integrationsPath(workspaceId)}
        >
          {t("socialPostsAi.errors.reconnectAi")}
        </Link>
      )
    }
    return (
      <Button onClick={run} size="sm" type="button" variant="outline">
        {t("composer.retry")}
      </Button>
    )
  })()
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
          create.reset()
          setLanguage(next)
        }}
        value={language}
        workspaceId={workspaceId}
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
          <IdeaCards
            count={MAX_SUGGESTIONS}
            disabled={create.isPending}
            language={language}
            onPick={(idea) => edit(idea.title)}
            workspaceId={workspaceId}
          />
        ) : null}
      </div>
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
      {create.isError ? (
        <p
          className="flex flex-wrap items-center gap-2 text-destructive text-sm"
          role="alert"
        >
          {errorCode === NEEDS_TOPIC_CODE
            ? t("socialPostsAi.prompt.needsTopic")
            : errorMessage(errorCode)}
          {errorAction}
        </p>
      ) : null}
      {guided}
    </section>
  )
}
