"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import type { DateTimePickerRef } from "@chatbotx.io/ui/components/ui/date-picker"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { acceptsImages, isVideoOnly } from "@chatbotx.io/utils/post-review"
import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useSearchParams } from "next/navigation"
import { useFormatter, useTimeZone, useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { useDebounce } from "use-debounce"
import {
  instantToWallClock,
  wallClockToInstant,
} from "@/components/calendar/calendar-grid"
import { ComposerAiMediaRow } from "@/features/social-posts-ai/components/composer-ai-media-row"
import { useComposerMediaMaker } from "@/features/social-posts-ai/components/composer-media-maker"
import { FactsNote } from "@/features/social-posts-ai/components/facts-note"
import { NoDestinationCard } from "@/features/social-posts-ai/components/no-destination-card"
import { PromptDraftSection } from "@/features/social-posts-ai/components/prompt-draft-section"
import { TimeSuggestionChips } from "@/features/social-posts-ai/components/time-suggestion-chips"
import { useAiChoices } from "@/features/social-posts-ai/hooks/use-ai-choices"
import { useAiFilled } from "@/features/social-posts-ai/hooks/use-ai-filled"
import { useApprovalSubmit } from "@/features/social-posts-ai/hooks/use-approval-submit"
import { usePostLanguage } from "@/features/social-posts-ai/hooks/use-post-language"
import { useProductImages } from "@/features/social-posts-ai/hooks/use-product-images"
import { composerReviewOf } from "@/features/social-posts-ai/lib/composer-review"
import {
  mediaSignature,
  moveMediaJobs,
} from "@/features/social-posts-ai/lib/media-job-memory"
import { placeVideo } from "@/features/social-posts-ai/lib/place-video"
import { applySavedFiles } from "@/features/social-posts-ai/lib/saved-files"
import { useLeaveGuard } from "@/hooks/use-leave-guard"
import { orpc } from "@/lib/orpc/query"
import { useComposerSubmit } from "../hooks/use-composer-submit"
import { allHaveFreeSlots, useFreeSlots } from "../hooks/use-free-slots"
import { usePublishDestinations } from "../hooks/use-publish-destinations"
import { useSavedBaseline } from "../hooks/use-saved-baseline"
import { isWaitingForApproval } from "../lib/approval"
import { MIN_SCHEDULE_LEAD_MS, plannedAtOf } from "../lib/calendar-items"
import { isEditablePost } from "../lib/composed-post-row"
import {
  buildContent,
  type ComposerPost,
  type ComposerState,
  canSaveComposer,
  everyTargetTimed,
  isLinkValid,
  largestMaxMedia,
  maxMediaOf,
  postTextOf,
  preselectSingleDestination,
  stateFromPost,
  strictestMaxCharacters,
  toggleDestination,
} from "../lib/composer-state"
import { withFeedPrefill } from "../lib/feed-prefill"
import {
  flattenDestinations,
  type PublishDestinationGroup,
} from "../lib/publish-destination-options"
import { ChangedElsewhereDialog } from "./changed-elsewhere-dialog"
import { ComposerFooter } from "./composer-footer"
import { ComposerPreviewAside } from "./composer-preview-aside"
import { ComposerScheduleSection } from "./composer-schedule-section"
import { ComposerTargetList } from "./composer-target-list"
import { ContentEditor } from "./content-editor"
import { DestinationPicker } from "./destination-picker"
import { PostPerformanceSection } from "./post-performance-section"
import { PostResultView } from "./post-result-view"
import type { ScheduleMode } from "./queue-control"
import { initialRepeat, isRepeatValid } from "./repeat-control"
import type { TargetDestination } from "./target-card"
import { hasTargetStates, TargetStatusList } from "./target-status"
import { VideoCoverPicker } from "./video-cover-picker"

const PREVIEW_DEBOUNCE_MS = 500

const destinationMap = (
  groups: PublishDestinationGroup[],
  post: ComposerPost | undefined,
): Map<string, TargetDestination> => {
  const map = new Map<string, TargetDestination>()
  for (const target of post?.targets ?? []) {
    map.set(target.destination.id, {
      avatar: target.destination.avatar,
      name: target.destination.name,
      provider: target.provider,
      socialAccountId: target.destination.socialAccountId,
      viaFacebook: false,
    })
  }
  for (const destination of flattenDestinations(groups)) {
    map.set(destination.id, {
      avatar: destination.avatar,
      name: destination.name ?? "",
      provider: destination.provider,
      socialAccountId: destination.socialAccountId,
      viaFacebook: destination.viaFacebook,
    })
  }
  return map
}

/** The time `?at=<ISO>` asks for, as the zone's wall clock; `undefined` when absent or unreadable. */
const scheduleFromSearch = (
  at: string | null,
  timezone: string,
): Date | undefined => {
  const instant = at ? new Date(at) : null
  return instant && !Number.isNaN(instant.getTime())
    ? instantToWallClock(instant, timezone)
    : undefined
}

/** The time a saved draft was planned for, as the zone's wall clock; scheduled posts show their own schedule. */
const plannedFromPost = (
  post: ComposerPost | undefined,
  timezone: string,
): Date | undefined => {
  const planned = post?.status === "draft" ? plannedAtOf(post) : null
  return planned ? instantToWallClock(planned, timezone) : undefined
}

const FREE_SLOT_PREVIEW_COUNT = 3
const INLINE_TIME_CHIPS = 2

const ComposerForm = ({
  aiText,
  groups,
  initial,
  onReload,
  readOnly,
  socialPost,
  workspaceId,
}: {
  aiText: boolean
  groups: PublishDestinationGroup[]
  initial: ComposerState
  /** Starts the editor over from the post as it is stored now. */
  onReload: () => void
  /** The workspace is blocked: nothing can be changed, published or retried. */
  readOnly: boolean
  socialPost: ComposerPost | undefined
  workspaceId: string
}) => {
  const t = useTranslations()
  const formatter = useFormatter()
  const timezone = useTimeZone() ?? "UTC"
  const searchParams = useSearchParams()
  const [scheduleAt, setScheduleAt] = useState<Date | undefined>(
    () =>
      scheduleFromSearch(searchParams.get("at"), timezone) ??
      plannedFromPost(socialPost, timezone),
  )
  const [state, setState] = useState<ComposerState>(initial)
  // The language the AI writes this post in (`null`: the page's); a saved draft keeps it in `aiStudio`.
  const { changeLanguage, language } = usePostLanguage(socialPost, workspaceId)
  // The idea cards of the empty editor wrote the text: its `[NAME]` gaps need asking about.
  const aiFilled = useAiFilled(socialPost, workspaceId)
  // The repeat rule of a series; the post is then a template, never scheduled itself.
  const [repeat, setRepeat] = useState<RecurrenceRule | null>(() =>
    initialRepeat(socialPost),
  )
  const [mode, setMode] = useState<ScheduleMode>("time")
  // A post that is not saved has a key of its own for its AI media jobs; they
  // follow the post's id when it is saved.
  const [unsavedKey] = useState(() => `composer-${crypto.randomUUID()}`)
  // Unsaved: the content, time or repeat differ from what loaded or was last saved.
  const baseline = useSavedBaseline({
    content: buildContent(state),
    repeat,
    scheduleAt,
  })
  const leaveGuard = useLeaveGuard(baseline.isDirty)
  // The stored version this editor's content started from: the post as it
  // loaded, then each save made here. A background refetch never moves it.
  const [version, setVersion] = useState(socialPost?.updatedAt)
  const {
    changedElsewhere,
    clearRefusedIssues,
    enqueue,
    isSaving,
    refusedIssues,
    save,
    schedule,
  } = useComposerSubmit({
    aiFilled: aiFilled.aiFilled,
    navigate: leaveGuard.navigate,
    content: buildContent(state),
    language,
    onCreated: (postId) => moveMediaJobs(workspaceId, unsavedKey, postId),
    onFilesSaved: (saved, post) => {
      setState((current) => applySavedFiles(current, saved))
      baseline.markSaved()
      setVersion(post.updatedAt)
    },
    repeat,
    signatureId: state.signatureId,
    socialPost,
    version,
    workspaceId,
  })
  const approval = useApprovalSubmit({
    navigate: leaveGuard.navigate,
    content: buildContent(state),
    onSaved: setVersion,
    socialPost,
    version,
    workspaceId,
  })
  const edit = (change: (current: ComposerState) => ComposerState) => {
    clearRefusedIssues()
    approval.clearRefusedIssues()
    setState(change)
  }
  const [debounced] = useDebounce(state, PREVIEW_DEBOUNCE_MS)
  const canWrite = Boolean(useAiChoices(workspaceId).data?.write.current)
  const linkedProductId = socialPost?.aiStudio?.productId ?? null
  const productImages = useProductImages(workspaceId, linkedProductId).images
  const pickerRef = useRef<Partial<DateTimePickerRef>>(null)
  const base = `/space/${workspaceId}/posts`

  const linkIsValid = isLinkValid(state.linkUrl)
  const contentTypes = useQuery(
    orpc.socialPostsAPIs.privateListSocialPostContentTypesAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  // The preview carries each destination's normalised text, limit and issues,
  // so one debounced call feeds the counters, the issue lists and the preview.
  const preview = useQuery(
    orpc.socialPostsAPIs.privatePreviewSocialPostAPI.queryOptions({
      enabled: debounced.targets.length > 0,
      input: {
        ...buildContent({
          ...debounced,
          linkUrl: isLinkValid(debounced.linkUrl) ? debounced.linkUrl : "",
        }),
        // The signature is appended at create, so the preview and the
        // counters show it too; a saved post already holds it in its text.
        signatureId: socialPost
          ? undefined
          : (debounced.signatureId ?? undefined),
        workspaceId,
      },
      placeholderData: keepPreviousData,
    }),
  )
  const items = state.targets.length > 0 ? (preview.data?.items ?? []) : []
  const previewIssues = items.flatMap((item) => item.issues)

  const allRefused =
    refusedIssues.length > 0 ? refusedIssues : approval.refusedIssues
  const issues = allRefused.length > 0 ? allRefused : previewIssues
  const scheduleInstant = scheduleAt
    ? wallClockToInstant(scheduleAt, timezone)
    : undefined
  const isTooSoon =
    scheduleInstant !== undefined &&
    scheduleInstant.getTime() < Date.now() + MIN_SCHEDULE_LEAD_MS
  // Every destination has a time of its own, so no shared time is needed.
  const isTimedPerDestination = everyTargetTimed(buildContent(state))
  const hasProgress = socialPost ? hasTargetStates(socialPost.targets) : false
  const locked = readOnly || isSaving || approval.isApproving
  const canSave =
    canSaveComposer(state) && linkIsValid && isRepeatValid(repeat) && !locked
  const destinations = destinationMap(groups, socialPost)
  const selectedIds = new Set(
    state.targets.map((target) => target.destinationId),
  )
  const isQueueing = mode !== "time" && repeat === null
  const freeSlots = useFreeSlots({
    destinationIds: [...selectedIds],
    enabled: isQueueing,
    limit: FREE_SLOT_PREVIEW_COUNT,
    workspaceId,
  })
  const destinationNames = new Map(
    [...destinations].map(([id, destination]) => [id, destination.name]),
  )
  const canQueue = isQueueing && allHaveFreeSlots(freeSlots)
  const providerOf = (destinationId: string) =>
    destinations.get(destinationId)?.provider
  const isVideoOnlyTarget = (destinationId: string) => {
    const provider = providerOf(destinationId)
    return provider !== undefined && isVideoOnly(provider)
  }
  // The files a video may replace: the shared ones and the own files of the
  // pages that take video only.
  const videoFiles = [
    ...state.media,
    ...state.targets.flatMap((target) =>
      isVideoOnlyTarget(target.destinationId) ? (target.media ?? []) : [],
    ),
  ]
  // A file the server is still converting for the networks: the post does not
  // wait for it, its original is posted (the footer says so).
  const processingMedia = [
    ...state.media,
    ...state.targets.flatMap((target) => target.media ?? []),
  ].find((file) => file.status === "processing")
  const mediaMaker = useComposerMediaMaker({
    destinationId: state.targets[0]?.destinationId,
    attachVideo: (files) =>
      edit((current) => placeVideo(current, files, isVideoOnlyTarget)),
    images: [...state.media, ...productImages],
    initialVideoJobId: socialPost?.aiStudio?.videoJobId,
    language,
    postId: socialPost?.status === "draft" ? socialPost.id : undefined,
    postText: postTextOf(state),
    scope: socialPost?.id ?? unsavedKey,
    signature: mediaSignature(videoFiles),
    unsaved: !socialPost,
    workspaceId,
  })
  // A post an AI series wrote and nobody approved: only "Approve" may schedule it.
  const awaiting = socialPost?.approvalState
  const isAwaiting = socialPost !== undefined && isWaitingForApproval(awaiting)
  const awaitingNote = (() => {
    if (!(isAwaiting && socialPost)) {
      return null
    }
    if (awaiting === "pending" && socialPost.approvalSlotAt) {
      return t("socialPostsAi.approval.composerNote.pending", {
        time: formatter.dateTime(socialPost.approvalSlotAt, {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: timezone,
        }),
      })
    }
    return awaiting === "rejected"
      ? t("socialPostsAi.approval.composerNote.rejected")
      : t("socialPostsAi.approval.composerNote.expired")
  })()
  const submitSchedule = () =>
    mode === "time" ? schedule(scheduleInstant, timezone) : enqueue(mode)

  return (
    <PromptDraftSection
      aiFilled={aiFilled.aiFilled}
      blockedNames={issues.flatMap(({ code, destinationId }) => {
        const destination = destinations.get(destinationId)
        return code === "mediaTooFew" &&
          destination &&
          acceptsImages(destination.provider)
          ? [destination.name ?? ""]
          : []
      })}
      isRepeating={repeat !== null}
      isTimeMode={mode === "time"}
      language={language}
      locked={locked}
      mediaScope={unsavedKey}
      onPickOwnTime={() => pickerRef.current?.focus?.()}
      scheduleInstant={scheduleInstant}
      setScheduleAt={setScheduleAt}
      socialPost={socialPost}
      state={state}
      timezone={timezone}
      updateState={edit}
      workspaceId={workspaceId}
    >
      {(prompt) => {
        const reviewIssues = composerReviewOf({
          // A `[NAME]` gap is a problem only in words an AI wrote.
          includeMissingFacts: prompt.isPromptDraft || aiFilled.aiFilled,
          items,
          state,
        })
        const progress =
          socialPost && hasProgress ? (
            <TargetStatusList
              disabled={readOnly}
              post={socialPost}
              retryLocked={baseline.isDirty || isSaving}
              workspaceId={workspaceId}
            />
          ) : null
        return (
          <div className="space-y-4">
            {leaveGuard.dialog}
            <ChangedElsewhereDialog
              onDismiss={() => changedElsewhere?.dismiss()}
              onLoadNewer={onReload}
              onOverwrite={() => changedElsewhere?.overwrite()}
              open={changedElsewhere !== null}
            />
            {prompt.banner}
            <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
              <div className="min-w-0 space-y-6">
                <DestinationPicker
                  disabled={locked}
                  groups={groups}
                  onToggle={(id) =>
                    edit((current) => toggleDestination(current, id))
                  }
                  selectedIds={selectedIds}
                  workspaceId={workspaceId}
                />
                <ContentEditor
                  aiFilled={aiFilled.aiFilled}
                  aiText={aiText}
                  canWrite={canWrite}
                  destinationProviders={
                    new Map(
                      [...destinations].flatMap(([id, destination]) =>
                        destination.provider
                          ? [[id, destination.provider] as const]
                          : [],
                      ),
                    )
                  }
                  disabled={locked}
                  language={language}
                  maxCharacters={strictestMaxCharacters(items)}
                  maxMedia={largestMaxMedia(
                    state.targets.map((target) => {
                      const provider = destinations.get(
                        target.destinationId,
                      )?.provider
                      return maxMediaOf(
                        contentTypes.data?.items.find(
                          (item) => item.provider === provider,
                        )?.contentTypes ?? [],
                        target.contentType,
                      )
                    }),
                  )}
                  mediaActions={
                    <ComposerAiMediaRow
                      disabled={locked}
                      media={mediaMaker.actionsFor(prompt.image)}
                    />
                  }
                  onAiFilled={aiFilled.set}
                  onChange={(changes) =>
                    edit((current) => ({ ...current, ...changes }))
                  }
                  onLanguageChange={changeLanguage}
                  signatureEnabled={!socialPost}
                  state={state}
                  workspaceId={workspaceId}
                />
                {prompt.blocks}
                {linkIsValid ? null : (
                  <p className="text-destructive text-sm">
                    {t("composer.linkInvalid")}
                  </p>
                )}
                {contentTypes.isError ? (
                  <p className="text-destructive text-sm">
                    {t("messages.errorLoadingData")}
                  </p>
                ) : null}
                {mediaMaker.panelFor(prompt.image)}
                <VideoCoverPicker
                  disabled={locked}
                  edit={edit}
                  providerOf={providerOf}
                  state={state}
                  typeOf={(destinationId) =>
                    state.targets.find(
                      (target) => target.destinationId === destinationId,
                    )?.contentType ??
                    items.find((item) => item.destinationId === destinationId)
                      ?.contentType
                  }
                  workspaceId={workspaceId}
                />
                <ComposerTargetList
                  aiText={aiText}
                  canWrite={canWrite}
                  destinations={destinations}
                  edit={edit}
                  issues={issues}
                  items={items}
                  language={language}
                  linkIsValid={linkIsValid}
                  locked={locked}
                  mediaJobs={{
                    scope: socialPost?.id ?? unsavedKey,
                    unsaved: !socialPost,
                  }}
                  networks={contentTypes.data?.items ?? []}
                  productImages={productImages}
                  review={reviewIssues}
                  state={state}
                  timezone={timezone}
                  workspaceId={workspaceId}
                />
              </div>

              <ComposerPreviewAside
                destinations={destinations}
                hasError={preview.isError}
                isLoading={preview.isFetching}
                items={items}
                media={state.media}
                targets={state.targets}
              />
            </div>

            {progress}

            {socialPost ? (
              <PostPerformanceSection
                post={socialPost}
                workspaceId={workspaceId}
              />
            ) : null}

            {prompt.isPromptDraft ||
            repeat !== null ||
            mode !== "time" ||
            state.targets.length === 0 ? (
              prompt.timeChips
            ) : (
              <TimeSuggestionChips
                autoPick={false}
                destinationId={state.targets[0]?.destinationId}
                disabled={locked}
                limit={INLINE_TIME_CHIPS}
                onPick={(instant) =>
                  setScheduleAt(instantToWallClock(instant, timezone))
                }
                onPickOwn={() => pickerRef.current?.focus?.()}
                scheduleInstant={scheduleInstant}
                timezone={timezone}
                workspaceId={workspaceId}
              />
            )}

            <ComposerScheduleSection
              awaitingApproval={isAwaiting}
              destinationNames={destinationNames}
              disabled={locked}
              freeSlots={freeSlots}
              isTooSoon={isTooSoon}
              mode={mode}
              onModeChange={setMode}
              onRepeatChange={setRepeat}
              onScheduleChange={setScheduleAt}
              pickerRef={pickerRef}
              repeat={repeat}
              scheduleAt={scheduleAt}
              socialPost={socialPost}
              timezone={timezone}
              workspaceId={workspaceId}
            />

            {awaitingNote ? (
              <p className="rounded-xl bg-primary/10 px-3.5 py-3 text-[13px] leading-snug">
                {awaitingNote}
              </p>
            ) : null}
            {isAwaiting && socialPost?.aiStudio?.unsupportedClaims?.length ? (
              <p className="rounded-xl bg-amber-500/10 px-3.5 py-3 text-[13px] text-amber-700 leading-snug dark:text-amber-400">
                {t("socialPostsAi.approval.unsupportedClaims")}
              </p>
            ) : null}
            {approval.facts ? <FactsNote facts={approval.facts} /> : null}

            <ComposerFooter
              approval={
                isAwaiting && socialPost
                  ? {
                      // The time to approve at: its own (pending) or a picked one (expired, rejected).
                      disabled:
                        !canSave ||
                        previewIssues.length > 0 ||
                        preview.isFetching ||
                        (socialPost.approvalState !== "pending" &&
                          (!scheduleInstant || isTooSoon)),
                      label: t(
                        approval.facts
                          ? "socialPostsAi.approval.approveAnyway"
                          : "socialPostsAi.approval.approve",
                      ),
                      onApprove: () => approval.approve(scheduleInstant),
                    }
                  : null
              }
              cancelHref={base}
              canSave={canSave}
              fillAction={prompt.fillAction}
              footerNote={prompt.footerNote}
              isPromptDraft={prompt.isPromptDraft}
              isSaving={isSaving}
              onPublish={() => save("now")}
              onSaveDraft={() => save("draft", scheduleInstant ?? null)}
              onSchedule={() => prompt.askBeforeSchedule(submitSchedule)}
              processingKind={processingMedia?.kind ?? null}
              publishDisabled={
                repeat !== null ||
                !canSave ||
                previewIssues.length > 0 ||
                preview.isFetching
              }
              refusedCount={allRefused.length}
              reviewCount={reviewIssues.length}
              scheduleDisabled={
                repeat !== null ||
                !canSave ||
                (isQueueing
                  ? !canQueue
                  : !(scheduleInstant || isTimedPerDestination) || isTooSoon) ||
                previewIssues.length > 0 ||
                preview.isFetching
              }
              scheduleLabel={prompt.scheduleLabel}
            />
          </div>
        )
      }}
    </PromptDraftSection>
  )
}

const ComposerSkeleton = () => (
  <div className="space-y-4">
    <Skeleton className="h-10 w-2/3" />
    <Skeleton className="h-40 w-full" />
    <Skeleton className="h-24 w-full" />
  </div>
)

const ComposerError = ({ onRetry }: { onRetry: () => void }) => {
  const t = useTranslations()
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center">
      <p className="text-destructive text-sm">
        {t("messages.errorLoadingData")}
      </p>
      <Button onClick={onRetry} size="sm" variant="outline">
        {t("composer.retry")}
      </Button>
    </div>
  )
}

/**
 * The composer page: loads the publish destinations (and the post, when
 * editing), then hands a ready state to the form.
 */
export const ComposerView = ({
  aiText = true,
  readOnly,
  socialPostId,
  workspaceId,
}: {
  /** AI writing tools; off for "Write it myself", which keeps only the AI image, video and assistant. */
  aiText?: boolean
  /** The workspace is blocked (trial or limit): look, do not change. */
  readOnly: boolean
  socialPostId?: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const destinations = usePublishDestinations(workspaceId)
  const post = useQuery(
    orpc.socialPostsAPIs.privateGetSocialPostAPI.queryOptions({
      enabled: Boolean(socialPostId),
      input: { id: socialPostId ?? "", workspaceId },
    }),
  )
  // Bumped to start the editor over from the stored post.
  const [revision, setRevision] = useState(0)
  // "Create post from this item" (Posts > Feeds > Items): resolved server side
  // from the ids, so no content travels in the address.
  const searchParams = useSearchParams()
  const feedId = socialPostId ? null : searchParams.get("fromFeed")
  const feedItemId = socialPostId ? null : searchParams.get("fromFeedItem")
  const feedPrefill = useQuery(
    orpc.postFeedsAPIs.privatePostFeedItemDraftContentAPI.queryOptions({
      enabled: Boolean(feedId && feedItemId),
      input: { id: feedId ?? "", itemId: feedItemId ?? "", workspaceId },
    }),
  )

  if (
    destinations.isPending ||
    (socialPostId && post.isPending) ||
    (feedId && feedItemId && feedPrefill.isPending)
  ) {
    return <ComposerSkeleton />
  }
  // Only a first load that failed: a background refresh that fails must not
  // take the editor, and what was typed in it, off the page.
  if (
    destinations.isLoadingError ||
    post.isLoadingError ||
    feedPrefill.isLoadingError
  ) {
    return (
      <ComposerError
        onRetry={() => {
          destinations.refetch()
          if (socialPostId) {
            post.refetch()
          }
          if (feedPrefill.isLoadingError) {
            feedPrefill.refetch()
          }
        }}
      />
    )
  }
  const groups = destinations.data.items
  if (flattenDestinations(groups).length === 0 && !post.data) {
    return <NoDestinationCard workspaceId={workspaceId} />
  }
  if (post.data && !isEditablePost(post.data)) {
    return (
      <PostResultView
        destinations={destinationMap(groups, post.data)}
        post={post.data}
        readOnly={readOnly}
        workspaceId={workspaceId}
      />
    )
  }

  return (
    <div className="space-y-4">
      {socialPostId ? (
        <h1 className="font-semibold text-lg">{t("posts.edit.title")}</h1>
      ) : null}
      <ComposerForm
        aiText={aiText}
        groups={groups}
        initial={
          post.data
            ? stateFromPost(post.data)
            : withFeedPrefill(
                preselectSingleDestination(groups),
                feedPrefill.data,
                groups,
              )
        }
        key={`${post.data?.id ?? `new-${feedItemId ?? ""}`}-${revision}`}
        onReload={async () => {
          await post.refetch()
          setRevision((current) => current + 1)
        }}
        readOnly={readOnly}
        socialPost={post.data}
        workspaceId={workspaceId}
      />
    </div>
  )
}
