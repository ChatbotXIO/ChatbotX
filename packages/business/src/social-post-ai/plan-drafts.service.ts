import { db } from "@chatbotx.io/database/client"
import {
  socialPostPlanRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import type { SocialPostPlanItemModel } from "@chatbotx.io/database/types"
import { resolveZonedInstant } from "@chatbotx.io/utils/recurrence"
import type { PlanDraftsOrigin } from "@chatbotx.io/worker-config"
import { ChatbotXException, notFoundException } from "../errors"
import { emitSocialPostChanged } from "../social-post/notify"
import { socialPostScheduleService } from "../social-post/schedule.service"
import { socialPostService } from "../social-post/service"
import { defaultSigner } from "./default-signer"
import { emitSocialPostPlanChanged } from "./plan-notify"
import { socialPostStudioService } from "./studio.service"
import type { StudioModelOps, StudioRun } from "./studio-shared"
import { followSharedText, targetsFromVariants } from "./variant-targets"

/** The code of a line that its worker claimed and never settled (see `failAbandonedItems`). */
export const PLAN_ITEM_WORKER_LOST_CODE = "workerLost"

/** One line a worker holds: `attempt` is its claim, the fence every write of the line checks. */
export type ClaimedPlanItem = Pick<
  SocialPostPlanItemModel,
  "attempt" | "id" | "planId" | "workspaceId"
> & {
  /** The idea the claim writes: part of the key of the paid call, so a re-claim after a crash finds its answer. */
  ideaId: string
}

/** The claim was lost (the line was claimed again, skipped or changed): nothing was written. */
class ClaimLostError extends Error {}

/** The idempotency key of a line's draft: one post per line, however often it is tried. */
export const planDraftKey = (planId: string, itemId: string): string =>
  `plan:${planId}:${itemId}`

class SocialPostPlanDraftService {
  /**
   * Takes the next line to write (see `claimNextItem`): `planned`, or
   * `drafting` whose claim ran out. `null` when none is left.
   */
  async claimNextItem(props: {
    planId: string
    workspaceId: string
  }): Promise<ClaimedPlanItem | null> {
    const item = await socialPostPlanRepository.claimNextItem(props)
    return item
      ? {
          attempt: item.attempt,
          id: item.id,
          ideaId: item.idea.id,
          planId: item.planId,
          workspaceId: item.workspaceId,
        }
      : null
  }

  /**
   * Writes the draft of a claimed line. The model call (the existing
   * draft-from-idea path, guarded and rate limited) runs outside any
   * transaction. Then ONE transaction locks the line for this claim, creates
   * the post with the key `plan:<planId>:<itemId>` and writes `socialPostId`
   * and `drafted` on the line, only while `attempt` is still this claim's: a
   * worker that lost its claim (another worker took the line after the lease
   * ran out) rolls back the post it just made and writes nothing, and a worker
   * that dies before the transaction leaves no post, so the line is claimed
   * again. The draft carries the suggested date and time as its planned time
   * only (never scheduled) and no media. Returns `false` when the claim was
   * lost. Throws what the model or the post check refused with; the caller
   * settles the line with `failItem`.
   */
  async writeItemDraft(props: {
    claim: ClaimedPlanItem
    /** Where `startPlanDrafts` was called from: the drafts say so. */
    createdVia: PlanDraftsOrigin
    run: StudioRun<Pick<StudioModelOps, "draftFromIdea">>
  }): Promise<boolean> {
    const { claim } = props
    const { planId, workspaceId } = claim
    const ref = { id: claim.id, planId, workspaceId }
    const [plan, item] = await Promise.all([
      socialPostPlanRepository.findById({ id: planId, workspaceId }),
      socialPostPlanRepository.findItem(ref),
    ])
    if (!(plan && item)) {
      throw notFoundException("Plan item not found")
    }
    if (item.attempt !== claim.attempt || item.status !== "drafting") {
      return false
    }
    const destinationIds = plan.destinationIds
    const destinations = await socialPostRepository.findDestinations({
      ids: destinationIds,
      workspaceId,
    })
    const providerOf = new Map(
      destinations.map((destination) => [destination.id, destination.provider]),
    )
    const draft = await socialPostStudioService.draftFromIdea({
      destinationIds,
      idea: item.idea,
      language: plan.language ?? undefined,
      publishDestinationId: destinationIds[0],
      run: props.run,
      workspaceId,
    })
    const [first] = draft.variants
    if (!first) {
      throw new ChatbotXException("The AI wrote no text.", "emptyOutput", 502)
    }
    // A plan's drafts start like any new post: with the default signature.
    const sign = await defaultSigner(workspaceId)
    const targets = targetsFromVariants({
      destinationIds,
      fallbackText: first.text,
      providerOf,
      variants: draft.variants,
    }).map((target) =>
      target.text ? { ...target, text: sign(target.text) } : target,
    )
    const afterWrite = await socialPostScheduleService.prepareDraftTime({
      plannedAt: resolveZonedInstant(item.date, item.time, plan.timezone),
      timezone: plan.timezone,
      workspaceId,
    })
    try {
      const postId = await db.transaction(async (tx) => {
        const locked = await socialPostPlanRepository.lockClaim(
          { ...ref, attempt: claim.attempt },
          tx,
        )
        if (!locked) {
          throw new ClaimLostError()
        }
        const post = await socialPostService.createInTx(tx, {
          afterWrite,
          aiStudio: plan.language ? { language: plan.language } : undefined,
          createdById: plan.createdBy,
          createdVia: props.createdVia,
          idempotencyKey: planDraftKey(planId, item.id),
          media: [],
          ...followSharedText({ targets, text: sign(first.text) }),
          workspaceId,
        })
        const written = await socialPostPlanRepository.markDrafted(
          { ...ref, attempt: claim.attempt, socialPostId: post.id },
          tx,
        )
        if (!written) {
          throw new ClaimLostError()
        }
        return post.id
      })
      await emitSocialPostChanged({
        socialPostId: postId,
        status: "draft",
        workspaceId,
      })
      await emitSocialPostPlanChanged({
        planId,
        status: "drafting",
        workspaceId,
      })
      return true
    } catch (error) {
      if (error instanceof ClaimLostError) {
        return false
      }
      throw error
    }
  }

  /**
   * The worker will not write this line now (the rate limit): it goes back to
   * `planned`, so no claim is held while the next step waits and any worker
   * can take the line. `false` when the claim was lost.
   */
  async releaseItem(props: { claim: ClaimedPlanItem }): Promise<boolean> {
    const { claim } = props
    return await socialPostPlanRepository.releaseItem({
      attempt: claim.attempt,
      id: claim.id,
      planId: claim.planId,
      workspaceId: claim.workspaceId,
    })
  }

  /** The line could not be written: `failed` with a code, only for this claim. `false` when the claim was lost. */
  async failItem(props: {
    claim: ClaimedPlanItem
    errorCode: string
  }): Promise<boolean> {
    const { claim } = props
    const failed = await socialPostPlanRepository.markFailed({
      attempt: claim.attempt,
      errorCode: props.errorCode,
      id: claim.id,
      planId: claim.planId,
      workspaceId: claim.workspaceId,
    })
    if (failed) {
      await emitSocialPostPlanChanged({
        planId: claim.planId,
        status: "drafting",
        workspaceId: claim.workspaceId,
      })
    }
    return failed
  }

  /**
   * Before the plan ends: lines whose claim ran out and that nobody settled
   * (the worker holding them died after this one last looked) become `failed`
   * with `workerLost`. They are shown, never left as `drafting` in a finished
   * plan, and a seller can change them (Change makes them `planned` again).
   */
  async failAbandonedItems(props: {
    planId: string
    workspaceId: string
  }): Promise<number> {
    return await socialPostPlanRepository.failAbandonedItems({
      errorCode: PLAN_ITEM_WORKER_LOST_CODE,
      planId: props.planId,
      workspaceId: props.workspaceId,
    })
  }
}

export const socialPostPlanDraftService = new SocialPostPlanDraftService()
