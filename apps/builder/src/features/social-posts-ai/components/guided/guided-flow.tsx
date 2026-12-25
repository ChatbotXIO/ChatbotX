"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import type { SocialPostAiStudio } from "@chatbotx.io/utils/post-ai-studio"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { isVideoOnly } from "@chatbotx.io/utils/post-review"
import { useQuery } from "@tanstack/react-query"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import { toast } from "sonner"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { flattenDestinations } from "@/features/social-posts/lib/publish-destination-options"
import { useLeaveGuard } from "@/hooks/use-leave-guard"
import { orpc } from "@/lib/orpc/query"
import { useAiStatus } from "../../hooks/use-ai-status"
import { useAiStudioUpdate } from "../../hooks/use-ai-studio-update"
import { useDefaultDestinations } from "../../hooks/use-default-destinations"
import { useGuidedAutoDraft } from "../../hooks/use-guided-auto-draft"
import { useGuidedKeep } from "../../hooks/use-guided-keep"
import { useGuidedMedia } from "../../hooks/use-guided-media"
import { useGuidedReview } from "../../hooks/use-guided-review"
import {
  type GuidedFlowState,
  guidedFlowReducer,
  initialGuidedFlowState,
  usableTime,
} from "../../lib/guided-flow-state"
import { forgetMediaJobs } from "../../lib/media-job-memory"
import { AiStepHeader } from "../ai-step-header"
import { LoadError } from "../load-error"
import { NoDestinationCard } from "../no-destination-card"
import { GuidedScreen } from "./guided-screen"
import { StepIdeas } from "./step-ideas"
import { StepMedia } from "./step-media"
import { GuidedStepRail } from "./step-rail"
import { StepReview } from "./step-review"
import { StepTime } from "./step-time"
import { StepWrite } from "./step-write"
import { WorkingScreen } from "./working-screen"

const MEDIA_ISSUE = "mediaRequired"
const PREVIOUS_STEP = { 1: 1, 2: 1, 3: 2, 4: 3, 5: 4 } as const

/** A half-made draft as the server keeps it (`aiStudio.guided`): the post, and the flow's step and choices. */
type GuidedResume = {
  /** All the draft keeps on the server: the media jobs it still waits on are in it. */
  aiStudio: SocialPostAiStudio
  /** The post's `updatedAt` (ms) when the flow last saved it. */
  savedAt: number
  socialPostId: string
  state: GuidedFlowState
}

/** The guided "create a post" flow, as a page of its own (`/posts/create?mode=guided`). */
export const GuidedFlowPage = ({
  resumeId,
  workspaceId,
}: {
  /** A half-made draft to come back to (`&resume=<post id>`). */
  resumeId: string | null
  workspaceId: string
}) => {
  const { push } = useRouter()
  const onClose = useCallback(
    () => push(`/space/${workspaceId}/posts`),
    [push, workspaceId],
  )
  return resumeId ? (
    <FlowFrame>
      <ResumeGate
        key={resumeId}
        onClose={onClose}
        resumeId={resumeId}
        workspaceId={workspaceId}
      >
        {(resume) => (
          <GuidedFlowRun
            resume={resume}
            startDestinationIds={[]}
            workspaceId={workspaceId}
          />
        )}
      </ResumeGate>
    </FlowFrame>
  ) : (
    <FreshStart workspaceId={workspaceId} />
  )
}

/**
 * The flow's own box: its steps scroll inside it, so the page itself must not.
 * 19.5rem is what the screen keeps around it: above, the shell's padding, the
 * posts tabs and the "Create post" row (9rem); below, the posts layout's
 * `pb-36` that keeps the assistant button clear (9rem) and the shell's bottom
 * padding (1.5rem).
 */
const FlowFrame = ({ children }: { children: React.ReactNode }) => (
  <div className="h-[calc(100dvh-19.5rem)] min-h-[400px] overflow-hidden rounded-xl border bg-card">
    {children}
  </div>
)

/**
 * Opening a half-made draft again: the post, with the flow's state the server
 * keeps for it, is read first. If it was changed somewhere else since the
 * flow saved it (the composer), is no longer a draft, or has no flow state
 * (the composer took it over), it opens in the composer instead of
 * overwriting the newer post; a post that is gone closes the flow.
 */
const ResumeGate = ({
  children,
  onClose,
  resumeId,
  workspaceId,
}: {
  children: (resume: GuidedResume) => React.ReactNode
  onClose: () => void
  resumeId: string
  workspaceId: string
}) => {
  // Read fresh every time the flow opens (never a cached copy). The verdict is
  // taken once, from the first answer (`ResumeVerdict`): the flow's own saves
  // refresh this query and make the post newer, which must not send the seller
  // to the composer. Edits made elsewhere are caught by the server on the next
  // save (`onlyIfUnchangedSince`).
  const post = useQuery(
    orpc.socialPostsAPIs.privateGetSocialPostAPI.queryOptions({
      input: { id: resumeId, workspaceId },
      refetchOnMount: "always",
      retry: false,
    }),
  )
  const answered = post.isFetchedAfterMount && post.data !== undefined
  const failed = post.isError && !answered
  useEffect(() => {
    if (failed) {
      onClose()
    }
  }, [failed, onClose])
  if (!(answered && post.data)) {
    return <FlowSkeleton />
  }
  const guided = post.data.aiStudio?.guided
  return (
    <ResumeVerdict
      resume={
        post.data.status === "draft" &&
        guided &&
        post.data.updatedAt.getTime() === guided.savedAt
          ? {
              ...guided,
              aiStudio: post.data.aiStudio ?? {},
              socialPostId: resumeId,
            }
          : null
      }
      socialPostId={resumeId}
      workspaceId={workspaceId}
    >
      {children}
    </ResumeVerdict>
  )
}

/** Keeps the verdict of the first answer: the flow when the draft is as the flow left it, else the composer. */
const ResumeVerdict = ({
  children,
  resume,
  socialPostId,
  workspaceId,
}: {
  children: (resume: GuidedResume) => React.ReactNode
  resume: GuidedResume | null
  socialPostId: string
  workspaceId: string
}) => {
  const router = useRouter()
  const studio = useAiStudioUpdate(workspaceId)
  const forget = studio.mutate
  const [opens] = useState(resume)
  useEffect(() => {
    if (!opens) {
      // It leaves "In progress": the composer owns it now.
      forget({ guided: null, id: socialPostId, workspaceId })
      router.push(`/space/${workspaceId}/posts/${socialPostId}/edit`)
    }
  }, [forget, opens, router, socialPostId, workspaceId])
  return opens ? children(opens) : <FlowSkeleton />
}

const FlowSkeleton = () => (
  <div aria-busy className="space-y-3 p-5">
    <Skeleton className="h-8 w-2/3 rounded-xl" />
    <Skeleton className="h-24 w-full rounded-xl" />
  </div>
)

/** A step that waits for what the AI can do (`getStatus`), or says it could not be read. */
const StatusPending = ({
  header,
  onRetry,
  failed,
}: {
  failed: boolean
  header: React.ReactNode
  onRetry: () => void
}) => (
  <GuidedScreen header={header}>
    {failed ? <LoadError onRetry={onRetry} /> : <FlowSkeleton />}
  </GuidedScreen>
)

/** A new post starts on the default pages, so it waits until they are known. */
const FreshStart = ({ workspaceId }: { workspaceId: string }) => {
  const defaults = useDefaultDestinations(workspaceId)
  if (defaults.isPending) {
    return (
      <FlowFrame>
        <FlowSkeleton />
      </FlowFrame>
    )
  }
  if (defaults.isError) {
    return <LoadError onRetry={defaults.refetch} />
  }
  // Nothing to post to: the flow would fail at its first AI call.
  if (defaults.ids.length === 0) {
    return <NoDestinationCard workspaceId={workspaceId} />
  }
  return (
    <FlowFrame>
      <GuidedFlowRun
        resume={null}
        startDestinationIds={defaults.ids}
        workspaceId={workspaceId}
      />
    </FlowFrame>
  )
}

const GuidedFlowRun = ({
  resume,
  startDestinationIds,
  workspaceId,
}: {
  resume: GuidedResume | null
  /** The pages of a new post (a resumed one keeps its own). */
  startDestinationIds: string[]
  workspaceId: string
}) => {
  const t = useTranslations()
  const [startState] = useState(() =>
    resume
      ? { ...resume.state, time: usableTime(resume.state.time) }
      : initialGuidedFlowState(startDestinationIds),
  )
  const [state, dispatch] = useReducer(guidedFlowReducer, startState)
  // Closing the flow saves the draft; a reload or the back button would not.
  const leaveGuard = useLeaveGuard(
    JSON.stringify(state) !== JSON.stringify(startState),
  )
  const destinations = usePublishDestinations(workspaceId)
  const groups = destinations.data?.items ?? []
  const destinationById = new Map(
    flattenDestinations(groups).map((destination) => [
      destination.id,
      destination,
    ]),
  )
  const providerOf = (id: string) => destinationById.get(id)?.provider
  // Its own key for the media jobs of a post that is not saved yet; they follow
  // the post's id when it is saved and are dropped when the flow closes unsaved.
  const unsavedKey = useRef(`guided-${crypto.randomUUID()}`)
  useEffect(
    () => () => forgetMediaJobs(workspaceId, unsavedKey.current),
    [workspaceId],
  )
  const status = useAiStatus(workspaceId)
  const keeper = useGuidedKeep({
    dispatch,
    existingPostId: resume?.socialPostId ?? null,
    existingUpdatedAt: resume?.savedAt ?? null,
    navigate: leaveGuard.navigate,
    providerOf,
    state,
    unsavedKey: unsavedKey.current,
    workspaceId,
  })
  const review = useGuidedReview({
    enabled: state.step === 3 || state.step === 5,
    providerOf,
    state,
    workspaceId,
  })
  const issues = review.data?.issues ?? []
  const autoDraft = useGuidedAutoDraft({
    destinationIds: state.destinationIds,
    dispatch,
    language: state.language ?? null,
    length: state.length ?? null,
    workspaceId,
  })

  /** Saves the draft and closes; `toast` says so too (the review's own "Save draft"). */
  const leave = async (options?: { toast: boolean }) => {
    if (autoDraft.working === "running") {
      autoDraft.stop()
    }
    const kept = await keeper.keep(state)
    if (kept.kind !== "saved") {
      return
    }
    if (options?.toast) {
      toast.success(t("composer.draftSaved"))
    }
    if (kept.id) {
      keeper.closeAfter("draft")
    } else {
      keeper.close()
    }
  }

  // Picking an idea is the press that lets step 2 write at once; a resumed or
  // re-shown step 2 waits for its own button instead (both calls are paid).
  const [ideaPicked, setIdeaPicked] = useState(false)
  // The press counts for the step 2 it opens, once: leaving step 2 uses it up,
  // so coming back to an unfinished step 2 waits for its own button.
  useEffect(() => {
    if (state.step !== 2) {
      setIdeaPicked(false)
    }
  }, [state.step])
  const pickIdea = (idea: PostIdea, media: ComposerMedia | null) => {
    setIdeaPicked(true)
    if (media) {
      dispatch({ media: [media], type: "setMedia" })
    }
    dispatch({ idea, type: "pickIdea" })
  }
  /** No AI: the seller's own words become the post's text for each network and go to the composer. */
  const pickWithoutAi = (text: string, media: ComposerMedia | null) => {
    const providers = [
      ...new Set(state.destinationIds.flatMap((id) => providerOf(id) ?? [])),
    ]
    keeper.openComposer({
      ...state,
      media: media ? [media] : state.media,
      variants: providers.map((provider) => ({ provider, text })),
    })
  }

  const setTime = useCallback(
    (time: GuidedFlowState["time"]) => dispatch({ time, type: "setTime" }),
    [],
  )

  const step = state.step
  const header = (
    <AiStepHeader
      onBack={() =>
        step === 1
          ? leave()
          : dispatch({ step: PREVIOUS_STEP[step], type: "goTo" })
      }
      onSaveDraft={step > 1 || resume !== null ? () => leave() : undefined}
      step={step}
      trailing={
        step === 5 ? (
          <Button
            className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-[13px]"
            onClick={() => keeper.openComposer()}
            type="button"
            variant="link"
          >
            {t("socialPostsAi.guided.step5.editMore")}
          </Button>
        ) : undefined
      }
    />
  )

  // The words a video is made from: the page that takes video only, else the first version.
  const videoText =
    state.variants.find((variant) => isVideoOnly(variant.provider))?.text ??
    state.variants[0]?.text ??
    ""
  const videoOnlyNames = state.destinationIds.flatMap((id) => {
    const provider = providerOf(id)
    return provider && isVideoOnly(provider)
      ? [destinationById.get(id)?.name ?? ""]
      : []
  })
  // The image and video jobs belong to the flow, not to step 3: a file that
  // finishes while the seller is on step 4 or 5 is adopted all the same.
  const mediaJobs = useGuidedMedia({
    initialJobIds: resume?.aiStudio,
    language: state.language ?? null,
    media: state.media,
    onCarouselChange: (carousel) => dispatch({ carousel, type: "setCarousel" }),
    onChange: (next) => dispatch({ media: next, type: "setMedia" }),
    onVideoChange: (next) => dispatch({ media: next, type: "setVideoMedia" }),
    postText: videoText,
    postId: keeper.postId(),
    scope: keeper.postId() ?? unsavedKey.current,
    videoMedia: state.videoMedia ?? [],
    videoOnlyNames,
    workspaceId,
  })

  const body = (() => {
    if (autoDraft.working !== "idle") {
      return (
        <WorkingScreen
          error={autoDraft.working === "failed" ? autoDraft.error : null}
          onRetry={() => autoDraft.chooseForMe(true)}
          onStop={() => {
            autoDraft.stop()
            dispatch({ step: 1, type: "goTo" })
          }}
          workspaceId={workspaceId}
        />
      )
    }
    const ai = status.data
    // Steps 1 and 3 depend on which AI is connected: until that is known they
    // show a skeleton, never "no AI connected".
    if (!ai && (step === 1 || step === 3)) {
      return (
        <StatusPending
          failed={status.isError}
          header={header}
          onRetry={status.refetch}
        />
      )
    }
    if (ai && step === 1) {
      return (
        <StepIdeas
          canWrite={ai.ai.canWrite}
          current={state.idea}
          destinationId={state.destinationIds[0]}
          header={header}
          language={state.language ?? null}
          length={state.length ?? null}
          onChooseForMe={() => autoDraft.chooseForMe()}
          onContinue={() => dispatch({ step: 2, type: "goTo" })}
          onLanguageChange={(language) =>
            dispatch({ language, type: "setLanguage" })
          }
          onLengthChange={(length) => dispatch({ length, type: "setLength" })}
          onPick={pickIdea}
          onPickWithoutAi={pickWithoutAi}
          workspaceId={workspaceId}
        />
      )
    }
    if (ai && step === 3) {
      return (
        <StepMedia
          ai={{
            aiVideo: ai.ai.aiVideo,
            canDrawImages: ai.ai.canDrawImages,
            canMakeVideo: ai.ai.canMakeVideo,
            canSpeak: ai.ai.canSpeak,
            canWrite: ai.ai.canWrite,
            jobs: mediaJobs,
            maxScenes: ai.limits.maxScenes,
            savedVoice: ai.aiInUse?.voice?.voice,
            savedVoiceName: ai.aiInUse?.voice?.voiceName,
            voiceCreditsPerCall: ai.aiInUse?.voice?.creditsPerCall,
          }}
          blockedNames={issues.flatMap((issue) =>
            issue.code === MEDIA_ISSUE && issue.destinationId !== null
              ? [destinationById.get(issue.destinationId)?.name ?? ""]
              : [],
          )}
          carousel={state.carousel}
          carouselDestinations={state.destinationIds.flatMap((id) => {
            const destination = destinationById.get(id)
            return destination
              ? [
                  {
                    name: destination.name ?? "",
                    provider: destination.provider,
                  },
                ]
              : []
          })}
          destinationId={state.destinationIds[0]}
          header={header}
          language={state.language ?? null}
          media={state.media}
          onCarouselChange={(next) =>
            dispatch({ carousel: next, type: "setCarousel" })
          }
          onChange={(media) => dispatch({ media, type: "setMedia" })}
          onNext={() => dispatch({ step: 4, type: "goTo" })}
          onScenesChange={(scenes) => dispatch({ scenes, type: "setScenes" })}
          postText={videoText}
          productId={state.idea?.productId ?? null}
          scenes={state.scenes}
          videoMedia={state.videoMedia ?? []}
          videoOnlyNames={videoOnlyNames}
          workspaceId={workspaceId}
        />
      )
    }
    switch (step) {
      case 2:
        return (
          <StepWrite
            autoStart={ideaPicked}
            dispatch={dispatch}
            header={header}
            onNext={() => dispatch({ step: 3, type: "goTo" })}
            state={state}
            workspaceId={workspaceId}
          />
        )
      case 4:
        return (
          <StepTime
            destinationId={state.destinationIds[0]}
            header={header}
            onChange={setTime}
            onNext={() => dispatch({ step: 5, type: "goTo" })}
            time={state.time}
            workspaceId={workspaceId}
          />
        )
      default:
        return (
          <StepReview
            dispatch={dispatch}
            groups={groups}
            header={header}
            isSaving={keeper.isSaving}
            issues={issues}
            jobs={mediaJobs}
            onSaveDraft={() => leave({ toast: true })}
            onSubmit={keeper.submit}
            state={state}
            workspaceId={workspaceId}
          />
        )
    }
  })()

  return (
    <div className="flex h-full min-h-0">
      {leaveGuard.dialog}
      <GuidedStepRail
        current={step}
        furthest={state.furthestStep}
        locked={autoDraft.working !== "idle"}
        onSelect={(next) => dispatch({ step: next, type: "goTo" })}
      />
      <div className="min-h-0 min-w-0 flex-1">{body}</div>
    </div>
  )
}
