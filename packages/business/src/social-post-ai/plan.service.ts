import { db, isUniqueViolationError } from "@chatbotx.io/database/client"
import {
  socialPostPlanRepository,
  socialPostRepository,
  socialPostSchedulingRepository,
} from "@chatbotx.io/database/repositories"
import type {
  SocialPostPlanItemModel,
  SocialPostPlanModel,
} from "@chatbotx.io/database/types"
import { toLogSafeError } from "@chatbotx.io/logger"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { resolvePostLanguage } from "@chatbotx.io/utils/post-language"
import { upcomingOccasions } from "@chatbotx.io/utils/post-occasions"
import { planFormatsFor } from "@chatbotx.io/utils/post-plan"
import {
  type PlanDays,
  type PlanSlot,
  plannedPostsWanted,
  planShortfallReason,
  planSlots,
  planStart,
} from "@chatbotx.io/utils/posting-slots"
import { resolveZonedInstant } from "@chatbotx.io/utils/recurrence"
import {
  enqueuePlanDraftsStep,
  type PlanDraftsOrigin,
} from "@chatbotx.io/worker-config"
import { conflictException, notFoundException } from "../errors"
import { logger } from "../logger"
import { socialPostingScheduleService } from "../social-post/posting-schedule.service"
import { earliestSchedule } from "../social-post/schedule-policy"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import { workspaceOccasionService } from "../workspace-occasion/service"
import { resolvePostAiModel } from "./ai-choice.service"
import { resolveDestinations } from "./destinations"
import { collectStudioSources } from "./page-sources"
import { decodePlanCursor, encodePlanCursor } from "./plan-cursor"
import {
  NeedsBusinessDescription,
  toItem,
  toSummary,
  unprocessable,
} from "./plan-dto"
import { emitSocialPostPlanChanged } from "./plan-notify"
import {
  type CreatePostPlanResult,
  PLAN_DRAFTS_IN_PROGRESS_CODE,
  PLAN_ITEM_NOT_EDITABLE_CODE,
  PLAN_NO_FREE_SLOT_CODE,
  PLAN_NOTHING_TO_DRAFT_CODE,
  PLAN_START_INVALID_CODE,
  PLAN_START_PAST_CODE,
  type PostPlan,
  type PostPlanItem,
  type PostPlanSummary,
} from "./plan-types"
import { runGuardedAiCall } from "./service"
import {
  claimFactsOf,
  deadlineFor,
  guardOf,
  needsBusinessDescription,
  type Scope,
  type StudioRun,
  studioProfileOf,
} from "./studio-shared"

/** The partial unique index that lets one plan per workspace be `drafting`. */
const DRAFTING_INDEX = "SocialPostPlan_workspaceId_drafting_key"

/** A plan asks for up to 30 ideas in one call, which takes longer than the 15 s of one idea list. */
const PLAN_CALL_SECONDS = 60
const PLAN_CALLS = 2
const REPLACE_CALLS = 2
/** Days past the plan's end searched for occasions, so a zone's local day never falls outside the list. */
const OCCASION_MARGIN_DAYS = 1

class SocialPostPlanService {
  /**
   * The posts AI proposes for the next `days` days on `destinationIds`, saved
   * as a plan. Nothing is drafted, scheduled or published. The times come from
   * the first destination's posting schedule (no schedule: 11:00 local) and
   * skip every time already queued on any of the destinations. A page with
   * nothing to build ideas from (the same rule as `suggestIdeas`) returns
   * `needsBusinessDescription` and the model is not called. The plan is saved
   * inside the guarded call, so a repeat of the same call returns the first
   * plan and never makes a second; every check that reads the workspace runs
   * in the guard's `prepare`, after the replay check, so a replay never fails
   * on what changed since.
   */
  async create(props: {
    country: string | null
    createdBy: string | null
    days: PlanDays
    destinationIds: string[]
    /** The language the plan's posts are written in (a BCP-47 code); omitted: the page's. */
    language?: string
    now?: Date
    postsPerWeek: number
    run: StudioRun
    /**
     * The first day of the plan, `YYYY-MM-DD` in the first destination's time
     * zone, counted in. Omitted: now, so today's remaining times are used.
     */
    startDate?: string
    workspaceId: string
  }): Promise<CreatePostPlanResult> {
    // The first destination is the plan's primary one: its posting schedule and
    // page profile decide the times and the ideas.
    const destinationIds = [...new Set(props.destinationIds)]
    const now = props.now ?? new Date()
    try {
      const { planId } = await runGuardedAiCall({
        ...guardOf(props.run),
        deadlineSeconds: PLAN_CALLS * PLAN_CALL_SECONDS,
        prepare: async (context) => {
          const [firstId] = destinationIds
          const destinations = await socialPostRepository.findDestinations({
            ids: destinationIds,
            workspaceId: props.workspaceId,
          })
          if (!firstId || destinations.length !== destinationIds.length) {
            throw notFoundException("Destination not found")
          }
          const scope: Scope = {
            publishDestinationId: firstId,
            workspaceId: props.workspaceId,
          }
          const from = earliestSchedule(now)
          const [profile, sources, schedule, occupied, ownDates] =
            await Promise.all([
              studioProfileOf(scope),
              collectStudioSources(scope),
              socialPostingScheduleService.get({
                destinationId: firstId,
                workspaceId: props.workspaceId,
              }),
              Promise.all(
                destinationIds.map((destinationId) =>
                  socialPostSchedulingRepository.listOccupiedSlots(
                    {
                      after: from,
                      destinationId,
                      workspaceId: props.workspaceId,
                    },
                    db,
                  ),
                ),
              ),
              workspaceOccasionService.list(props.workspaceId),
            ])
          if (needsBusinessDescription(profile, sources)) {
            throw new NeedsBusinessDescription()
          }
          const start = planStart({
            earliest: from,
            startDate: props.startDate,
            timezone: schedule.timezone,
          })
          if ("error" in start) {
            throw unprocessable(
              start.error === "past"
                ? PLAN_START_PAST_CODE
                : PLAN_START_INVALID_CODE,
              start.error === "past"
                ? "The start date is already over. Pick today or a later day."
                : "The start date is not a real day, or is more than a year ahead.",
            )
          }
          const slots = planSlots({
            days: props.days,
            firstDate: start.firstDate,
            from: start.after,
            occupied: occupied.flat(),
            postsPerWeek: props.postsPerWeek,
            schedule,
          })
          if (slots.length === 0) {
            throw unprocessable(
              PLAN_NO_FREE_SLOT_CODE,
              "No posting time is free in this period.",
            )
          }
          // The AI is resolved last: a page with nothing to build from, or no
          // free time, is told so even when no AI is connected yet.
          const ops = await props.run.prepare(context)
          return {
            firstDate: start.firstDate,
            formats: planFormatsFor(destinations.map((d) => d.provider)),
            ops,
            ownDates,
            profile,
            slots,
            sources,
            timezone: schedule.timezone,
          }
        },
        produce: async (prepared, signal) => {
          const items = await prepared.ops.suggestPlan({
            claimFacts: claimFactsOf(prepared.sources),
            excludeTitles: [],
            formats: prepared.formats,
            language: resolvePostLanguage({
              explicit: props.language,
              profile: prepared.profile,
            }),
            occasions: upcomingOccasions({
              country: props.country,
              days: props.days + OCCASION_MARGIN_DAYS,
              // The window starts at the plan's first day, not at today.
              from: resolveZonedInstant(
                prepared.firstDate,
                "12:00",
                prepared.timezone,
              ),
              ownDates: prepared.ownDates,
              timezone: prepared.timezone,
            }),
            profile: prepared.profile,
            signal,
            slots: prepared.slots,
            sources: prepared.sources,
          })
          const plan = await socialPostPlanRepository.create({
            createdBy: props.createdBy,
            days: props.days,
            destinationIds,
            items,
            language: props.language ?? null,
            postsPerWeek: props.postsPerWeek,
            timezone: prepared.timezone,
            workspaceId: props.workspaceId,
          })
          return { planId: plan.id }
        },
        request: {
          choice: props.run.choice,
          days: props.days,
          // In order: the first one is the primary (profile, times, zone), so
          // the same ids in another order are another request.
          destinationIds,
          op: "createPlan",
          postsPerWeek: props.postsPerWeek,
          // Only when sent, so a call without one keeps the key it always had.
          ...(props.language ? { language: props.language } : {}),
          // Only when sent, so a call without one keeps the key it always had.
          ...(props.startDate ? { startDate: props.startDate } : {}),
        },
        workspaceId: props.workspaceId,
      })
      return {
        plan: await this.get({ planId, workspaceId: props.workspaceId }),
      }
    } catch (error) {
      if (error instanceof NeedsBusinessDescription) {
        return { needsBusinessDescription: true }
      }
      throw error
    }
  }

  /**
   * The time zone `create` reads a start date in: the posting-schedule zone of
   * the first destination it would use (`resolveDestinations`), else
   * `fallback` (the workspace's). The plan form's earliest date uses it, so the
   * form and the server agree on what "already over" means.
   */
  async startTimezone(props: {
    fallback: string
    workspaceId: string
  }): Promise<string> {
    try {
      const [firstId] = await resolveDestinations({
        workspaceId: props.workspaceId,
      })
      if (!firstId) {
        return props.fallback
      }
      return (
        await socialPostingScheduleService.get({
          destinationId: firstId,
          workspaceId: props.workspaceId,
        })
      ).timezone
    } catch {
      // No ready destination (or none readable): the plan cannot be made yet.
      return props.fallback
    }
  }

  /** The plan and all its lines, in two queries. */
  async get(props: { planId: string; workspaceId: string }): Promise<PostPlan> {
    const plan = await socialPostPlanRepository.findById({
      id: props.planId,
      workspaceId: props.workspaceId,
    })
    if (!plan) {
      throw notFoundException("Plan not found")
    }
    const items = await socialPostPlanRepository.listItems({
      planId: plan.id,
      workspaceId: props.workspaceId,
    })
    return {
      ...toSummary(plan),
      items: items.map(toItem),
      plannedCount: items.length,
      requestedCount: plannedPostsWanted(plan.days, plan.postsPerWeek),
      shortfallReason: planShortfallReason({
        days: plan.days,
        planned: items.length,
        postsPerWeek: plan.postsPerWeek,
      }),
    }
  }

  /**
   * One page of the workspace's plans without their lines, newest first.
   * `cursor` is the `nextCursor` of the previous page.
   */
  async list(props: {
    cursor?: string
    limit: number
    workspaceId: string
  }): Promise<{ nextCursor: string | null; plans: PostPlanSummary[] }> {
    const rows = await socialPostPlanRepository.list({
      after: props.cursor ? decodePlanCursor(props.cursor) : undefined,
      limit: props.limit,
      workspaceId: props.workspaceId,
    })
    const page = rows.slice(0, props.limit)
    const last = page.at(-1)
    return {
      nextCursor:
        rows.length > props.limit && last
          ? encodePlanCursor({ createdAt: last.cursorAt, id: last.id })
          : null,
      plans: page.map(toSummary),
    }
  }

  /** One line, read alone (one query). */
  async getItem(props: {
    itemId: string
    planId: string
    workspaceId: string
  }): Promise<PostPlanItem> {
    const item = await socialPostPlanRepository.findItem({
      id: props.itemId,
      planId: props.planId,
      workspaceId: props.workspaceId,
    })
    if (!item) {
      throw notFoundException("Plan item not found")
    }
    return toItem(item)
  }

  /**
   * Leaves a line out. One conditional UPDATE on the line's status: a line a
   * worker holds or has drafted is refused with 409 `planItemNotEditable`, and
   * the other lines are never touched.
   */
  async skipItem(props: {
    itemId: string
    planId: string
    workspaceId: string
  }): Promise<PostPlanItem> {
    const ref = {
      id: props.itemId,
      planId: props.planId,
      workspaceId: props.workspaceId,
    }
    return await this.settle(ref, await socialPostPlanRepository.skipItem(ref))
  }

  /**
   * Takes a skipped line back (`planned` again). One conditional UPDATE on the
   * status: a line that is not `skipped` is refused with 409
   * `planItemNotEditable`.
   */
  async restoreItem(props: {
    itemId: string
    planId: string
    workspaceId: string
  }): Promise<PostPlanItem> {
    const ref = {
      id: props.itemId,
      planId: props.planId,
      workspaceId: props.workspaceId,
    }
    return await this.settle(
      ref,
      await socialPostPlanRepository.restoreItem(ref),
    )
  }

  /**
   * Asks AI for another idea for the same date, time and format, and writes
   * it with one conditional UPDATE on the line's status (see `skipItem`).
   */
  async replaceItem(props: {
    country: string | null
    itemId: string
    planId: string
    run: StudioRun
    workspaceId: string
  }): Promise<PostPlanItem> {
    const ref = {
      id: props.itemId,
      planId: props.planId,
      workspaceId: props.workspaceId,
    }
    const plan = await this.get(props)
    const item = plan.items.find((candidate) => candidate.id === props.itemId)
    if (!item) {
      throw notFoundException("Plan item not found")
    }
    if (item.status !== "planned" && item.status !== "failed") {
      throw this.notEditable()
    }
    const { baseIdeaId, idea } = await this.askReplacement(props, plan, item)
    const written = await socialPostPlanRepository.replaceItemIdea({
      ...ref,
      baseIdeaId,
      idea,
    })
    if (written) {
      return toItem(written)
    }
    // Nothing was written: the line no longer holds the idea this answer was
    // made to replace. A repeat of an earlier answer (the same key sent again)
    // finds the line already holding it or already moved on; either way the
    // current line is the truth, so it is returned and never overwritten (a
    // 409 would only make the caller read it again).
    const current = await socialPostPlanRepository.findItem(ref)
    if (!current) {
      throw notFoundException("Plan item not found")
    }
    if (
      current.idea.id !== baseIdeaId &&
      (current.status === "planned" || current.status === "failed")
    ) {
      return toItem(current)
    }
    throw this.notEditable()
  }

  private async askReplacement(
    props: {
      country: string | null
      run: StudioRun
      workspaceId: string
    },
    plan: PostPlan,
    item: PostPlanItem,
  ): Promise<{ baseIdeaId: string; idea: PostIdea }> {
    const scope: Scope = {
      publishDestinationId: plan.destinationIds[0],
      workspaceId: props.workspaceId,
    }
    const [profile, sources, ownDates] = await Promise.all([
      studioProfileOf(scope),
      collectStudioSources(scope),
      workspaceOccasionService.list(props.workspaceId),
    ])
    const slot: PlanSlot = { date: item.date, time: item.time }
    return await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(REPLACE_CALLS),
      produce: async (ops, signal) => {
        const [suggestion] = await ops.suggestPlan({
          claimFacts: claimFactsOf(sources),
          excludeTitles: plan.items.map((candidate) => candidate.idea.title),
          formats: [item.format],
          language: resolvePostLanguage({
            explicit: plan.language,
            profile,
          }),
          // Only the line's own day matters, so the window is that day: it
          // does not depend on when the plan started or on today.
          occasions: upcomingOccasions({
            country: props.country,
            days: 0,
            from: resolveZonedInstant(item.date, "12:00", plan.timezone),
            ownDates,
            timezone: plan.timezone,
          }),
          profile,
          signal,
          slots: [slot],
          sources,
        })
        // The idea it replaces travels with the answer, so a replay of this
        // answer can tell the line has moved on.
        return { baseIdeaId: item.idea.id, idea: suggestion.idea }
      },
      // Only what names this call: the plan, the line and the AI. The titles
      // the AI avoids change with every replace, so they are not part of it;
      // the caller's own key then replays the same answer after a lost response.
      request: {
        choice: props.run.choice,
        itemId: item.id,
        op: "replacePlanItem",
        planId: plan.id,
      },
      workspaceId: props.workspaceId,
    })
  }

  /** The written line, or why nothing was written: a missing line is 404, a line a worker holds is 409. */
  private async settle(
    ref: { id: string; planId: string; workspaceId: string },
    written: SocialPostPlanItemModel | null,
  ): Promise<PostPlanItem> {
    if (written) {
      return toItem(written)
    }
    if (!(await socialPostPlanRepository.findItem(ref))) {
      throw notFoundException("Plan item not found")
    }
    throw this.notEditable()
  }

  private notEditable() {
    return conflictException(
      "This line is being written or was already drafted.",
      PLAN_ITEM_NOT_EDITABLE_CODE,
    )
  }

  /**
   * Marks the plan `drafting` (with a lease) so the drafting worker writes one
   * draft per `planned` line. A `ready` plan, or a `done` one with a `planned`
   * line again, can start. One plan per workspace can be `drafting`: a plan
   * whose lease ran out is released first, and a live one makes the call 409
   * `planDraftsInProgress` (the partial unique index decides when two calls
   * race). No model is called here.
   */
  async startDrafts(props: {
    /** Where the call came from (carried to every draft made). */
    createdVia: PlanDraftsOrigin
    planId: string
    workspaceId: string
  }): Promise<PostPlan> {
    // No AI to write with: refused here, before the plan flips, with the
    // `aiNotConnected` answer and its `fix`, instead of failing every line.
    await resolvePostAiModel({ workspaceId: props.workspaceId })
    const ref = { id: props.planId, workspaceId: props.workspaceId }
    const inProgress = () =>
      conflictException(
        "Drafts are already being written for a plan of this workspace.",
        PLAN_DRAFTS_IN_PROGRESS_CODE,
      )
    let started: SocialPostPlanModel | null
    try {
      started = await socialPostPlanRepository.startDrafting(ref)
    } catch (error) {
      throw isUniqueViolationError(error, DRAFTING_INDEX) ? inProgress() : error
    }
    if (!started) {
      const plan = await socialPostPlanRepository.findById(ref)
      if (!plan) {
        throw notFoundException("Plan not found")
      }
      throw plan.status === "drafting"
        ? inProgress()
        : unprocessable(
            PLAN_NOTHING_TO_DRAFT_CODE,
            "No line of this plan is waiting for a draft.",
          )
    }
    await this.enqueueDrafts(props)
    await emitSocialPostPlanChanged({
      planId: props.planId,
      status: "drafting",
      workspaceId: props.workspaceId,
    })
    return await this.get(props)
  }

  /**
   * Queues the worker that writes the drafts, right after the plan flipped to
   * `drafting`. The BullMQ id carries the moment of this start, so a restart
   * (the plan was stalled and released) is never dropped by a job of the
   * earlier start that still exists; two starts cannot race because the
   * database lets one plan per workspace be `drafting`. A job that cannot be
   * queued puts the plan back to `ready` (otherwise nothing would ever write
   * it) and the error reaches the caller. What the worker does is decided by
   * the database (lease, claims), never by BullMQ.
   */
  private async enqueueDrafts(props: {
    createdVia: PlanDraftsOrigin
    planId: string
    workspaceId: string
  }): Promise<void> {
    try {
      await enqueuePlanDraftsStep({
        after: { generation: Date.now(), kind: "start" },
        createdVia: props.createdVia,
        planId: props.planId,
        workspaceId: props.workspaceId,
      })
    } catch (error) {
      logger.error(
        { err: toLogSafeError(error), planId: props.planId },
        "plan drafts: the job could not be queued, the plan is released",
      )
      await socialPostPlanRepository.releaseDrafting({
        id: props.planId,
        workspaceId: props.workspaceId,
      })
      throw error
    }
  }

  /**
   * The sweeper's work for plans whose worker is gone (stalled: the drafting
   * lease ran out and a whole lease more passed): a plan with nothing left to
   * write ends (`done`), the others are started again (the stalled one is
   * released first, so the workspace's one drafting plan is never blocked) and
   * a new job is queued. At most `limit` plans a run.
   *
   * A plan that cannot be started (the workspace is frozen, no AI is connected,
   * the job could not be queued) is RELEASED to `ready`, with the open screens
   * told: it leaves the stalled set, so it is never retried every minute and
   * never takes a place in the batch from a plan that can restart. The seller
   * starts it again when they can. There is no caller to ask where the plan
   * came from, so the drafts of a restart are attributed from the plan's creator
   * (`ui` for a member, `api` otherwise).
   */
  async reconcileStalled(props: { limit: number }): Promise<number> {
    const stalled = await socialPostPlanRepository.findStalled(props)
    let restarted = 0
    for (const plan of stalled) {
      const ids = { planId: plan.id, workspaceId: plan.workspaceId }
      try {
        if (
          await socialPostPlanRepository.finishStalled({
            id: plan.id,
            workspaceId: plan.workspaceId,
          })
        ) {
          await emitSocialPostPlanChanged({ ...ids, status: "done" })
          continue
        }
        const { freezeReason } = await resolveWorkspaceFreezeReasonById(
          plan.workspaceId,
        )
        if (freezeReason) {
          await this.releaseDrafting({ ...ids, onlyIfStalled: true })
          continue
        }
        await this.startDrafts({
          ...ids,
          createdVia: plan.createdBy ? "ui" : "api",
        })
        restarted += 1
      } catch (error) {
        logger.warn(
          { err: toLogSafeError(error), planId: plan.id },
          "plan drafts: a stalled plan could not be started again, it is released",
        )
        try {
          await this.releaseDrafting({ ...ids, onlyIfStalled: true })
        } catch (releaseError) {
          logger.error(
            { err: toLogSafeError(releaseError), planId: plan.id },
            "plan drafts: a stalled plan could not be released",
          )
        }
      }
    }
    return restarted
  }

  /**
   * The drafting stops for now (the day's AI limit is used up): the plan goes
   * back to `ready` with its other lines still `planned`, so starting it again
   * (tomorrow) writes them. Tells the open screens.
   */
  async releaseDrafting(props: {
    /** The sweeper: release only a plan that is still stalled (see the repository). */
    onlyIfStalled?: boolean
    planId: string
    workspaceId: string
  }): Promise<void> {
    const released = await socialPostPlanRepository.releaseDrafting({
      id: props.planId,
      onlyIfStalled: props.onlyIfStalled,
      workspaceId: props.workspaceId,
    })
    if (released) {
      await emitSocialPostPlanChanged({
        planId: props.planId,
        status: "ready",
        workspaceId: props.workspaceId,
      })
    }
  }

  /** The drafting worker's heartbeat; `false` means stop (see {@link PostPlan}). */
  async renewDraftingLease(props: {
    planId: string
    workspaceId: string
  }): Promise<boolean> {
    return await socialPostPlanRepository.renewDraftingLease({
      id: props.planId,
      workspaceId: props.workspaceId,
    })
  }

  /** The drafting worker ends the plan; `false` when it is not `drafting` or still has work (see {@link PostPlan}). */
  async finishDrafting(props: {
    planId: string
    workspaceId: string
  }): Promise<boolean> {
    const finished = await socialPostPlanRepository.finishDrafting({
      id: props.planId,
      workspaceId: props.workspaceId,
    })
    if (finished) {
      await emitSocialPostPlanChanged({
        planId: props.planId,
        status: "done",
        workspaceId: props.workspaceId,
      })
    }
    return finished
  }
}

export const socialPostPlanService = new SocialPostPlanService()
