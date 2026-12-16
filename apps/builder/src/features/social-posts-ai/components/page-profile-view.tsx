"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { Fragment, useEffect, useState } from "react"
import { useWorkspaceRealtimeEvents } from "@/features/realtime/use-workspace-realtime-events"
import { PROVIDER_LABELS } from "@/features/social-accounts/lib/connections"
import { PreviewPagePicker } from "@/features/social-posts/components/post-preview"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import { previewPages } from "@/features/social-posts/lib/preview-media-layout"
import {
  flattenDestinations,
  type PublishDestinationOption,
} from "@/features/social-posts/lib/publish-destination-options"
import { useAiStatus } from "../hooks/use-ai-status"
import {
  usePageProfile,
  useRebuildPageProfile,
  useUpdatePageProfile,
} from "../hooks/use-page-profile"
import { usePostsAiErrorMessage } from "../hooks/use-posts-ai-error-message"
import { PAGE_PROFILE_FIELD_MAX_CHARS } from "../page-profile-schema"
import { LoadError } from "./load-error"
import { NeedsAiNote } from "./needs-ai-note"
import { NoDestinationCard } from "./no-destination-card"
import { PageProfileFieldCard } from "./page-profile-field-card"
import { PageProfileInstructions } from "./page-profile-instructions"
import { NotReadBanner, RebuildFooter } from "./page-profile-rebuild"

/** Two tries of 60 s plus the wait between them: a read that takes longer than this is slow, not running. */
const PAGE_PROFILE_SLOW_AFTER_MS = 3 * 60_000

const ProfileSkeleton = () => (
  <div aria-busy className="space-y-2.5">
    {[0, 1, 2, 3].map((item) => (
      <Skeleton className="h-24 w-full rounded-xl" key={item} />
    ))}
  </div>
)

/** The page has too little to learn from: the seller says what they sell. */
const ThinCard = ({
  destinationId,
  readOnly,
  workspaceId,
}: {
  destinationId: string
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const errorMessage = usePostsAiErrorMessage()
  const update = useUpdatePageProfile()
  const [sells, setSells] = useState("")
  const value = sells.trim()
  return (
    <section className="space-y-2 rounded-xl bg-amber-500/10 px-3.5 py-3">
      <h2 className="font-semibold text-[15px] text-amber-700 leading-snug dark:text-amber-400">
        {t("socialPostsAi.pageProfile.thinTitle")}
      </h2>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (value) {
            update.mutate({
              destinationId,
              fields: { sells: value },
              workspaceId,
            })
          }
        }}
      >
        <label className="font-medium text-[13px]" htmlFor="page-profile-sells">
          {t("socialPostsAi.pageProfile.sellsQuestion")}
        </label>
        <div className="flex gap-2">
          <Input
            className="min-h-8 pointer-coarse:min-h-11 flex-1 rounded-xl bg-card"
            disabled={readOnly || update.isPending}
            id="page-profile-sells"
            maxLength={PAGE_PROFILE_FIELD_MAX_CHARS}
            onChange={(event) => setSells(event.target.value)}
            placeholder={t("socialPostsAi.pageProfile.sellsPlaceholder")}
            value={sells}
          />
          <Button
            className="pointer-coarse:min-h-11"
            disabled={readOnly || update.isPending || !value}
            type="submit"
          >
            {t("actions.save")}
          </Button>
        </div>
      </form>
      {update.isError ? (
        <p className="text-destructive text-xs" role="alert">
          {errorMessage(errorCodeOf(update.error))}
        </p>
      ) : null}
    </section>
  )
}

/** A dropdown of the destinations when the workspace has several; the choice is kept in the address. */
const DestinationSwitcher = ({
  activeId,
  destinations,
  workspaceId,
}: {
  activeId: string
  destinations: PublishDestinationOption[]
  workspaceId: string
}) => {
  const t = useTranslations()
  const router = useRouter()
  const pages = previewPages(
    destinations.map((destination) => ({
      destinationId: destination.id,
      provider: destination.provider,
    })),
    new Map(
      destinations.map((destination) => [
        destination.id,
        {
          avatar: destination.avatar,
          name: destination.name ?? "",
          provider: destination.provider,
        },
      ]),
    ),
    (provider) => PROVIDER_LABELS[provider],
  )
  return (
    <PreviewPagePicker
      ariaLabel={t("socialPostsAi.pageProfile.pickPage")}
      onChoose={(id) =>
        router.replace(
          `/space/${workspaceId}/posts/ai-profile?destination=${id}`,
        )
      }
      pages={pages}
      selectedId={activeId}
    />
  )
}

/**
 * "What the AI understands about your page" (screen F): what it sells, how it
 * writes, the contact details and what customers ask, each with where the AI
 * read it, plus the seller's own notes. What the seller fixed is kept when the
 * page is read again.
 */
export const PageProfileView = ({
  destinationId,
  readOnly = false,
  workspaceId,
}: {
  /** From the address; the first destination of the workspace when absent. */
  destinationId?: string
  readOnly?: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const destinations = usePublishDestinations(workspaceId)
  const all = flattenDestinations(destinations.data?.items ?? [])
  // A page that is gone (an old link) falls back to the first one, so the
  // switcher still lists the others; while the list loads the address is kept.
  const isKnown =
    destinations.isPending ||
    all.some((destination) => destination.id === destinationId)
  const activeId = (isKnown ? destinationId : undefined) ?? all[0]?.id
  const profile = usePageProfile(workspaceId, activeId)
  const { refetch } = profile
  const rebuild = useRebuildPageProfile()

  // A re-read the seller asked for is awaited until the worker reports it
  // (`pageProfileChanged`); the profile is never polled. Both flags remember
  // the destination they are about, so switching destination drops them.
  // `refreshFailed`: that read ended without a profile, so the one shown is
  // the old one.
  const [awaitingId, setAwaitingId] = useState<string | null>(null)
  const [refreshFailedId, setRefreshFailedId] = useState<string | null>(null)
  const awaiting = awaitingId !== null && awaitingId === activeId
  const refreshFailed = refreshFailedId !== null && refreshFailedId === activeId
  useWorkspaceRealtimeEvents({
    pageProfileChanged: (event) => {
      if (event.data.destinationId !== activeId) {
        return
      }
      setAwaitingId(null)
      setRefreshFailedId(event.data.status === "failed" ? activeId : null)
      refetch()
    },
  })

  const data = profile.data
  const hasEdit = Boolean(
    data &&
      (data.sells.editedByUser ||
        data.voice.editedByUser ||
        data.contact.editedByUser),
  )
  const isReading = data?.status === "building" || awaiting
  // Never read, never edited, nothing running: say so at once; the seller starts the read.
  const showNotRead = data?.status === "notRead" && !awaiting

  // One timer, not a poll: a read that outlasts its two tries says so and
  // stops the spinner. A late event still refreshes the page.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!isReading) {
      setSlow(false)
      return
    }
    const timer = setTimeout(() => setSlow(true), PAGE_PROFILE_SLOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [isReading])

  const status = useAiStatus(workspaceId)
  const needsAi = status.data?.ai.canWrite === false

  const askRebuild = () => {
    if (!activeId) {
      return
    }
    setRefreshFailedId(null)
    rebuild.mutate(
      { destinationId: activeId, workspaceId },
      { onSuccess: () => setAwaitingId(activeId) },
    )
  }

  const header = (
    <header className="space-y-1">
      <h1 className="font-bold text-[22px] tracking-tight">
        {t("socialPostsAi.pageProfile.title")}
      </h1>
      <p className="text-[13px] text-muted-foreground">
        {t("socialPostsAi.pageProfile.intro")}
      </p>
    </header>
  )

  const body = (() => {
    if (destinations.isError || profile.isError) {
      return (
        <LoadError
          onRetry={() => {
            destinations.refetch()
            profile.refetch()
          }}
        />
      )
    }
    if (destinations.isPending) {
      return <ProfileSkeleton />
    }
    if (!activeId) {
      return <NoDestinationCard workspaceId={workspaceId} />
    }
    // Never read and nothing written: the banner above has the one action.
    if (showNotRead && !hasEdit) {
      return null
    }
    // Nothing to show yet: the first read is running and the seller has
    // written nothing.
    if (
      !data ||
      ((data.status === "building" || data.status === "notRead") && !hasEdit)
    ) {
      return slow ? (
        <p className="rounded-lg bg-muted px-3 py-2 text-[13px] leading-snug">
          {t("socialPostsAi.pageProfile.slow")}
        </p>
      ) : (
        <ProfileSkeleton />
      )
    }
    const showFields = data.status === "ready" || hasEdit
    const filled = (value: string) => data.status !== "building" || value
    // Keyed by the destination: an open editor and its draft belong to one
    // page, so switching page never saves page A's text into page B.
    return (
      <Fragment key={activeId}>
        {data.status === "thin" && !hasEdit ? (
          <ThinCard
            destinationId={activeId}
            readOnly={readOnly}
            workspaceId={workspaceId}
          />
        ) : null}
        {data.status === "failed" ? (
          <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-amber-700 leading-snug dark:text-amber-400">
            {t("socialPostsAi.pageProfile.failedTitle")}
          </p>
        ) : null}
        {showFields ? (
          <>
            {filled(data.sells.value) ? (
              <PageProfileFieldCard
                destinationId={activeId}
                editableAs="sells"
                editedByUser={data.sells.editedByUser}
                readOnly={readOnly}
                sources={data.sells.sources}
                title={t("socialPostsAi.pageProfile.sells")}
                value={data.sells.value}
                workspaceId={workspaceId}
              />
            ) : null}
            {filled(data.voice.value) ? (
              <PageProfileFieldCard
                destinationId={activeId}
                editableAs="voice"
                editedByUser={data.voice.editedByUser}
                readOnly={readOnly}
                sources={data.voice.sources}
                title={t("socialPostsAi.pageProfile.voice")}
                value={data.voice.value}
                workspaceId={workspaceId}
              />
            ) : null}
            {filled(data.contact.value) ? (
              <PageProfileFieldCard
                destinationId={activeId}
                editableAs="contact"
                editedByUser={data.contact.editedByUser}
                readOnly={readOnly}
                sources={data.contact.sources}
                title={t("socialPostsAi.pageProfile.contact")}
                value={data.contact.value}
                workspaceId={workspaceId}
              />
            ) : null}
            {data.status === "building" ? null : (
              <PageProfileFieldCard
                destinationId={activeId}
                editableAs={null}
                readOnly={readOnly}
                sources={data.commonQuestions.sources}
                title={t("socialPostsAi.pageProfile.questions")}
                value={data.commonQuestions.value.join(" · ")}
                workspaceId={workspaceId}
              />
            )}
          </>
        ) : null}
        <PageProfileInstructions
          destinationId={activeId}
          instructions={data.instructions}
          readOnly={readOnly}
          workspaceId={workspaceId}
        />
      </Fragment>
    )
  })()

  return (
    <div className="flex w-full flex-col gap-2.5">
      {header}
      {all.length > 1 && activeId ? (
        <DestinationSwitcher
          activeId={activeId}
          destinations={all}
          workspaceId={workspaceId}
        />
      ) : null}
      <section className="space-y-2.5 pb-4">
        {needsAi ? (
          <NeedsAiNote workspaceId={workspaceId}>
            {t("composer.aiErrors.notConnected")}
          </NeedsAiNote>
        ) : null}
        {showNotRead ? (
          <NotReadBanner
            error={rebuild.isError ? rebuild.error : null}
            isPending={rebuild.isPending}
            onRead={askRebuild}
            readOnly={readOnly || needsAi}
            workspaceId={workspaceId}
          />
        ) : null}
        {body}
      </section>
      {activeId &&
      data &&
      !showNotRead &&
      (data.status !== "building" || hasEdit) ? (
        <RebuildFooter
          builtAt={data.builtAt}
          error={rebuild.isError ? rebuild.error : null}
          isPending={rebuild.isPending}
          isReading={isReading}
          onRebuild={askRebuild}
          readOnly={readOnly || needsAi}
          refreshFailed={refreshFailed}
          slow={slow}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}
