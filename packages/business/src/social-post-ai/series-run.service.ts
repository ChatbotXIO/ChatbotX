import { db } from "@chatbotx.io/database/client"
import {
  socialPostApprovalRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  AI_SERIES_MEMORY_RUNS,
  type AiSeriesMemory,
} from "@chatbotx.io/utils/ai-series-schedule"
import type { PostIdeaClaim } from "@chatbotx.io/utils/post-idea-claims"
import {
  type PostLanguage,
  resolvePostLanguage,
} from "@chatbotx.io/utils/post-language"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { postStudioActionByMediaKind } from "@chatbotx.io/worker-config"
import { aiMediaJobService } from "../ai-media-job/service"
import { ChatbotXException, validationException } from "../errors"
import { logger } from "../logger"
import { aiSeriesService } from "../social-post/ai-series.service"
import type { ClaimedPreparation } from "../social-post/ai-series-types"
import { MediaImportSession } from "../social-post/media"
import {
  announcePostAwaitingApproval,
  emitSocialPostChanged,
} from "../social-post/notify"
import { socialPostScheduleService } from "../social-post/schedule.service"
import { socialPostService } from "../social-post/service"
import { resolvePostAiImageModel } from "./ai-choice.service"
import { defaultSigner } from "./default-signer"
import { readProductFacts } from "./page-sources"
import { importProductImage } from "./product-image"
import {
  AI_DAILY_LIMIT_CODE,
  givePostAiDailySlotsBack,
  runGuardedAiCall,
  socialPostAiService,
  takePostAiDailySlots,
} from "./service"
import { findStudioProduct, type StudioProduct } from "./studio-product"
import {
  deadlineFor,
  guardOf,
  type StudioProfile,
  type StudioRun,
  studioProfileOf,
} from "./studio-shared"
import { followSharedText, targetsFromVariants } from "./variant-targets"

/** A model call: the run's text, retried once when it repeats an earlier run. */
const SERIES_RUN_CALLS = 2
const IMAGE_CALLER = "ai-series"

/** What a run's post keeps in `aiStudio`: its own language and the claims no data supports; `undefined` when neither. */
const seriesAiStudio = (
  language: string | undefined,
  claims: readonly PostIdeaClaim[] | undefined,
) =>
  language || claims?.length
    ? {
        ...(language ? { language } : {}),
        ...(claims?.length ? { unsupportedClaims: [...claims] } : {}),
      }
    : undefined
/** The day's AI calls an image job uses: it draws one picture (as `aiCallsOf` counts for `createMedia`). */
const IMAGE_JOB_PICTURES = 1

/** What one run's text call returns (see `writeSeriesRun` in the AI package). */
export type SeriesRunDraft = {
  angle: string
  missingFacts: string[]
  opening: string
  productId: string | null
  /** Claims the post still makes that no data supports: kept on the post for the approver. */
  unsupportedClaims?: PostIdeaClaim[]
  variants: { provider: SocialProvider; text: string }[]
}

/** The model call, bound to the model the caller resolved (this package cannot import the AI package). */
export type SeriesRunOps = {
  writeSeriesRun: (input: {
    language: PostLanguage | null
    memory: AiSeriesMemory
    products: StudioProduct[]
    profile: StudioProfile
    providerLimits: { limit: number; provider: SocialProvider }[]
    providers: SocialProvider[]
    signal: AbortSignal
    topic: string
  }) => Promise<SeriesRunDraft>
}

/** The claim was lost (an edit, a pause, an end, another worker): nothing was written. */
class ClaimLostError extends Error {}

/** The idempotency key of a run's post: one post per series and slot, however often it is tried. */
export const seriesRunKey = (recurrenceId: string, slot: Date): string =>
  `ai-series:${recurrenceId}:${slot.toISOString()}`

const recent = (items: readonly string[]): string[] =>
  items.slice(-AI_SERIES_MEMORY_RUNS)

/** The memory after this run: the newest last, the oldest dropped. */
const remember = (
  memory: AiSeriesMemory,
  draft: SeriesRunDraft,
): AiSeriesMemory => ({
  angles: recent([...memory.angles, draft.angle]),
  openings: recent([...memory.openings, draft.opening]),
  productIds: recent(
    draft.productId
      ? [...memory.productIds, draft.productId]
      : memory.productIds,
  ),
})

class SocialPostAiSeriesRunService {
  /**
   * Prepares one claimed run: the text (one guarded model call, outside any
   * transaction), the product image when the run is about a product, then ONE
   * transaction that creates the draft post (key `ai-series:<id>:<slot>`,
   * planned at the slot, `pending` approval, never scheduled) and settles the
   * run as `prepared` under the series lock and the claim's fence. A claim
   * that was lost before or during the call rolls the post back, gives the
   * claim up (`releaseClaim`) and returns `false`. A picture the AI should draw
   * is started after the post is stored; a run with no picture at all is
   * shown as `needsMedia` in the run list (derived from the post, not stored). Throws what the model or the post
   * check refused with; the caller settles the run with `fail` or retries.
   */
  async prepare(props: {
    claim: ClaimedPreparation
    run: StudioRun<SeriesRunOps>
  }): Promise<boolean> {
    const { claim } = props
    const { workspaceId } = claim
    const series = await aiSeriesService.findClaimedRun(claim)
    if (!series) {
      await aiSeriesService.releaseClaim(claim)
      return false
    }
    if (series.recorded) {
      // A rerun of a run that already has its ledger row: pay nothing, only
      // move the series past the slot.
      await db.transaction(
        async (tx) =>
          await aiSeriesService.settleRunInTx(tx, {
            errorCode: null,
            fence: claim.fence,
            outcome: "prepared",
            recurrenceId: claim.recurrenceId,
            slot: claim.slot,
            socialPostId: null,
            workspaceId,
          }),
      )
      return false
    }
    const destinationIds = [...new Set(series.destinationIds)].sort()
    const [destinations, profile, products, targets] = await Promise.all([
      socialPostRepository.findDestinations({
        ids: destinationIds,
        workspaceId,
      }),
      studioProfileOf({
        publishDestinationId: destinationIds[0],
        workspaceId,
      }),
      readProductFacts(workspaceId),
      socialPostAiService.textTargetsForDestinations({
        destinationIds,
        workspaceId,
      }),
    ])
    if (destinations.length === 0) {
      throw validationException("destinations", "A destination was not found.")
    }
    const providerOf = new Map(
      destinations.map((destination) => [destination.id, destination.provider]),
    )
    const language = resolvePostLanguage({
      explicit: series.language,
      profile,
      sellerText: series.topic,
    })
    const postLanguage =
      language?.source === "post" ? (language.code ?? undefined) : undefined
    const draft = await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(SERIES_RUN_CALLS),
      produce: async (ops, signal) =>
        await ops.writeSeriesRun({
          language,
          memory: series.memory,
          products,
          profile,
          providerLimits: targets.limits,
          providers: targets.providers,
          signal,
          topic: series.topic,
        }),
      request: {
        choice: props.run.choice,
        destinationIds,
        language: series.language,
        memory: series.memory,
        op: "writeSeriesRun",
        slot: claim.slot.toISOString(),
        topic: series.topic,
      },
      workspaceId,
    })
    const [first] = draft.variants
    if (!first) {
      throw new ChatbotXException("The AI wrote no text.", "emptyOutput", 502)
    }
    const sign = await defaultSigner(workspaceId)
    const found = draft.productId
      ? await findStudioProduct(workspaceId, draft.productId)
      : null
    const session = new MediaImportSession(workspaceId)
    const media = await importProductImage(session, found?.imageUrl)
    const planned = await socialPostScheduleService.prepareDraftTime({
      plannedAt: claim.slot,
      timezone: series.timezone,
      workspaceId,
    })
    // The picture's AI call is taken from the day's Posts AI calls before the
    // transaction (the counter is in Redis, the job row in Postgres) and given
    // back on every path that makes no new job; with none left the post is
    // made without a picture (needsMedia), like a workspace with no image AI.
    // A product with a picture that could not be imported is never replaced by an invented one.
    const drawsImage =
      media.length === 0 &&
      !found?.imageUrl &&
      (await imageAiReady(workspaceId)) &&
      (await takeImageSlot(workspaceId))
    let stored: { imageJobId: string | null; postId: string | null }
    try {
      stored = await db.transaction(async (tx) => {
        // The claim is checked under the series lock before anything is
        // written: a lost claim writes nothing; a run that already has its
        // ledger row (a rerun after a crash) only moves the series on.
        const state = await aiSeriesService.checkClaimInTx(tx, claim)
        if (state === "lost") {
          throw new ClaimLostError()
        }
        if (state === "recorded") {
          await aiSeriesService.settleRunInTx(tx, {
            errorCode: null,
            fence: claim.fence,
            outcome: "prepared",
            recurrenceId: claim.recurrenceId,
            slot: claim.slot,
            socialPostId: null,
            workspaceId,
          })
          return { imageJobId: null, postId: null }
        }
        const post = await socialPostService.createInTx(tx, {
          afterWrite: async (inner, id) => {
            await planned(inner, id)
            await socialPostApprovalRepository.markPending(
              { id, slotAt: claim.slot, workspaceId },
              inner,
            )
          },
          aiStudio: seriesAiStudio(postLanguage, draft.unsupportedClaims),
          createdById: null,
          createdVia: "aiSeries",
          idempotencyKey: seriesRunKey(claim.recurrenceId, claim.slot),
          linkUrl: found?.linkUrl ?? null,
          media,
          ...followSharedText({
            targets: targetsFromVariants({
              destinationIds,
              fallbackText: first.text,
              providerOf,
              variants: draft.variants,
            }).map((target) => ({ ...target, text: sign(target.text) })),
            text: sign(first.text),
          }),
          workspaceId,
        })
        // Stored with the post: a crash after the commit leaves a `queued`
        // row for the media sweeper. `null` (limit reached) leaves the post
        // with no picture on its way, which the run list shows as needsMedia.
        const imageJob = drawsImage
          ? await aiMediaJobService.createImageInTx(tx, {
              actorId: null,
              aspect: "1:1",
              attachToSocialPostId: post.id,
              caller: IMAGE_CALLER,
              idempotencyKey: seriesRunKey(claim.recurrenceId, claim.slot),
              kind: "image",
              language: postLanguage,
              publishDestinationId: destinationIds[0],
              text: first.text,
              workspaceId,
            })
          : null
        const settled = await aiSeriesService.settleRunInTx(tx, {
          errorCode: null,
          facts: found
            ? {
                name: found.product.name,
                price: found.product.price,
                productId: found.product.id,
              }
            : null,
          fence: claim.fence,
          memory: remember(series.memory, draft),
          outcome: "prepared",
          recurrenceId: claim.recurrenceId,
          slot: claim.slot,
          socialPostId: post.id,
          workspaceId,
        })
        if (!settled) {
          throw new ClaimLostError()
        }
        if (!post.created) {
          await session.cleanup()
        }
        return {
          imageJobId: imageJob?.created ? imageJob.id : null,
          postId: post.id,
        }
      })
    } catch (error) {
      if (drawsImage) {
        await givePostAiDailySlotsBack(workspaceId, IMAGE_JOB_PICTURES)
      }
      await session.cleanup()
      if (error instanceof ClaimLostError) {
        await aiSeriesService.releaseClaim(claim)
        return false
      }
      throw error
    }
    if (drawsImage && !stored.imageJobId) {
      // No new job (limit reached, a replay of an earlier run's job, a rerun):
      // this run drew nothing.
      await givePostAiDailySlotsBack(workspaceId, IMAGE_JOB_PICTURES)
    }
    if (!stored.postId) {
      await session.cleanup()
      return false
    }
    await emitSocialPostChanged({
      socialPostId: stored.postId,
      status: "draft",
      workspaceId,
    })
    await announcePostAwaitingApproval({
      slotAt: claim.slot,
      socialPostId: stored.postId,
      workspaceId,
    })
    if (stored.imageJobId) {
      await this.queueImageJob(stored.imageJobId, stored.postId, workspaceId)
    }
    return true
  }

  /**
   * The run cannot be prepared (and will not be tried again): settles it as
   * `prepareFailed` with `errorCode`, only for this claim. A claim that was
   * lost is given up instead. `false` when the claim was lost.
   */
  async fail(props: {
    claim: ClaimedPreparation
    errorCode: string
  }): Promise<boolean> {
    const { claim } = props
    const settled = await db.transaction(
      async (tx) =>
        await aiSeriesService.settleRunInTx(tx, {
          errorCode: props.errorCode,
          fence: claim.fence,
          outcome: "prepareFailed",
          recurrenceId: claim.recurrenceId,
          slot: claim.slot,
          socialPostId: null,
          workspaceId: claim.workspaceId,
        }),
    )
    if (!settled) {
      await aiSeriesService.releaseClaim(claim)
    }
    return settled
  }

  /**
   * Puts the image job stored with the post on the queue. A failure here is
   * only logged: the row is `queued`, so the media sweeper enqueues it again.
   */
  private async queueImageJob(
    jobId: string,
    socialPostId: string,
    workspaceId: string,
  ): Promise<void> {
    try {
      await aiMediaJobService.queueStored({ id: jobId, workspaceId })
    } catch (error) {
      logger.warn(
        { err: toLogSafeError(error), jobId, socialPostId },
        "ai series: the image job was not announced",
      )
    }
  }
}

/** Takes the image job's AI call from the day's; `false` when the day's calls are used up. */
const takeImageSlot = async (workspaceId: string): Promise<boolean> => {
  try {
    await takePostAiDailySlots(workspaceId, IMAGE_JOB_PICTURES)
    return true
  } catch (error) {
    if (
      error instanceof ChatbotXException &&
      error.code === AI_DAILY_LIMIT_CODE
    ) {
      return false
    }
    throw error
  }
}

/** This build can draw and the workspace has an AI that can. */
const imageAiReady = async (workspaceId: string): Promise<boolean> =>
  Boolean(
    postStudioActionByMediaKind.image &&
      (await resolvePostAiImageModel({ workspaceId })),
  )

export const socialPostAiSeriesRunService = new SocialPostAiSeriesRunService()
