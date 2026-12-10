import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  socialPostRecurrenceRepository as recurrenceRepository,
  socialPostAiSeriesRepository as repository,
  type SocialPostRecurrencePatch,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import {
  AI_SERIES_PAGE_DEFAULT,
  AI_SERIES_PAGE_MAX,
  type AiSeriesMemory,
  type AiSeriesRunFacts,
  aiSeriesMemorySchema,
  nextAiSeriesSlots,
} from "@chatbotx.io/utils/ai-series-schedule"
import { postAiLimits } from "@chatbotx.io/utils/post-ai-limits"
import { toLocalSlot } from "@chatbotx.io/utils/recurrence"
import type { SocialPostCreatedVia } from "@chatbotx.io/utils/social-post"
import { BaseService } from "../base.service"
import {
  ChatbotXException,
  conflictException,
  notFoundException,
  validationException,
} from "../errors"
import { resolveDestinations } from "../social-post-ai/destinations"
import {
  afterOf,
  assertSameRequest,
  carrierRule,
  cleanDestinations,
  cleanTimezone,
  cleanTopic,
  destinationIdsOf,
  endedError,
  firstSlotAfter,
  firstSlotOrThrow,
  lockSeries,
  parseSchedule,
  type SeriesRef,
  sameSet,
  scheduleKey,
  toDto,
  withSeries,
} from "./ai-series-internal"
import {
  AI_SERIES_AI_BLOCKED_RECHECK_MS,
  AI_SERIES_FROZEN_RECHECK_MS,
  AI_SERIES_LIMIT_REACHED_CODE,
  AI_SERIES_PREPARE_LEASE_MS,
  type AiSeriesDto,
  type AiSeriesPage,
  type AiSeriesRunPage,
  type ClaimedPreparation,
} from "./ai-series-types"
import {
  RECURRENCE_OCCURRENCES_PAGE_DEFAULT,
  RECURRENCE_OCCURRENCES_PAGE_MAX,
} from "./recurrence.service"
import { IDEMPOTENCY_KEY_CONFLICT_CODE, socialPostService } from "./service"

/**
 * The ids the caller's named destinations resolve to now, or `null` when they
 * no longer resolve (a page renamed, disconnected or gone): a replay cannot
 * compare them then. Any other failure is thrown.
 */
const stillResolvedIds = async (
  destinations: string[],
  workspaceId: string,
): Promise<string[] | null> => {
  try {
    return await resolveDestinations({ destinations, workspaceId })
  } catch (error) {
    if (error instanceof ChatbotXException) {
      return null
    }
    throw error
  }
}

const HOLD_MS = {
  aiBlocked: AI_SERIES_AI_BLOCKED_RECHECK_MS,
  frozen: AI_SERIES_FROZEN_RECHECK_MS,
} as const

class AiSeriesService extends BaseService {
  // ---- lifecycle ------------------------------------------------------------

  /**
   * Creates a series: a draft template post that only holds the destinations,
   * and the series row, in one transaction. Content is not needed; the AI
   * writes each run. The first run is the first slot after now; when that is
   * inside the lead time it is already due for preparation, so the next
   * `claimDuePreparations` takes it. A repeated `idempotencyKey` returns the
   * series it made the first time. At most `POST_AI_SERIES_MAX` series per
   * workspace may be live (not ended).
   */
  async create(input: {
    createdById: string | null
    createdVia: SocialPostCreatedVia
    destinationIds: readonly string[]
    idempotencyKey?: string | null
    /** The language of the runs (a BCP-47 code, already checked); omitted or null: the page's. */
    language?: string | null
    schedule: unknown
    timezone: string
    topic: string
    workspaceId: string
  }): Promise<AiSeriesDto> {
    const { workspaceId } = input
    const language = input.language ?? null
    const aiTopic = cleanTopic(input.topic)
    const aiSchedule = parseSchedule(input.schedule)
    const timezone = cleanTimezone(input.timezone)
    const destinationIds = cleanDestinations(input.destinationIds)

    const seriesId = await db.transaction(async (tx) => {
      await repository.lockWorkspaceSeries(workspaceId, tx)
      const template = await socialPostService.createInTx(tx, {
        createdById: input.createdById,
        createdVia: input.createdVia,
        idempotencyKey: input.idempotencyKey,
        targets: destinationIds.map((destinationId) => ({ destinationId })),
        workspaceId,
      })
      if (!template.created) {
        const existing = await recurrenceRepository.findByPost(
          { socialPostId: template.id, workspaceId },
          tx,
        )
        if (existing?.mode !== "ai") {
          throw conflictException(
            "The post could not be created",
            IDEMPOTENCY_KEY_CONFLICT_CODE,
          )
        }
        assertSameRequest(existing, {
          language,
          schedule: aiSchedule,
          timezone,
          topic: aiTopic,
        })
        return existing.id
      }
      if (
        (await repository.countLive(workspaceId, tx)) >=
        postAiLimits().aiSeriesMax
      ) {
        const limitReached = conflictException(
          `A workspace can have ${postAiLimits().aiSeriesMax} AI series at once. End one before starting another`,
          AI_SERIES_LIMIT_REACHED_CODE,
        )
        limitReached.data = {
          fix: "End a series you no longer need (`socialPosts.endAiSeries`), then call again.",
        }
        throw limitReached
      }
      const now = await recurrenceRepository.selectDbNow(tx)
      const [nextRunAt] = nextAiSeriesSlots({
        after: now,
        count: 1,
        schedule: aiSchedule,
        timezone,
      })
      if (!nextRunAt) {
        throw validationException(
          "schedule",
          "No date of the schedule is in the future",
        )
      }
      const row = await repository.insert(
        {
          accountedThroughAt: now,
          aiSchedule,
          aiTopic,
          language,
          nextRunAt,
          rule: carrierRule({ now, schedule: aiSchedule, timezone }),
          socialPostId: template.id,
          workspaceId,
        },
        tx,
      )
      return row.id
    })
    return await this.get({ id: seriesId, workspaceId })
  }

  /**
   * The series a repeated `idempotencyKey` already made, or `null` when the key
   * is new or belongs to an ordinary post. Read before the caller resolves
   * destinations, so an identical retry still answers after the pages changed.
   * The same key with another topic, schedule, time zone or (when the caller
   * named destinations that still resolve) destination set is a 409. Named
   * destinations that no longer resolve (a page renamed or disconnected since)
   * cannot be compared: the series the key made is returned.
   */
  async replayOf(input: {
    /** The destinations as the caller named them (ids or names); leave out when it named none (then they are not compared). */
    destinations?: string[]
    idempotencyKey: string
    language?: string | null
    schedule: unknown
    timezone: string
    topic: string
    workspaceId: string
  }): Promise<AiSeriesDto | null> {
    const { workspaceId } = input
    const post = await socialPostRepository.findByIdempotencyKey({
      idempotencyKey: input.idempotencyKey.trim(),
      workspaceId,
    })
    if (!post) {
      return null
    }
    const row = await recurrenceRepository.findByPost({
      socialPostId: post.id,
      workspaceId,
    })
    if (row?.mode !== "ai") {
      return null
    }
    assertSameRequest(row, {
      language: input.language ?? null,
      schedule: parseSchedule(input.schedule),
      timezone: cleanTimezone(input.timezone),
      topic: cleanTopic(input.topic),
    })
    const stored = await destinationIdsOf(row)
    const named = input.destinations
      ? await stillResolvedIds(input.destinations, workspaceId)
      : null
    if (named && !sameSet(named, stored)) {
      throw conflictException(
        "This idempotency key was already used with a different request",
        IDEMPOTENCY_KEY_CONFLICT_CODE,
      )
    }
    return await toDto(row, stored)
  }

  async get(input: SeriesRef): Promise<AiSeriesDto> {
    const row = await repository.findById(input)
    if (!row) {
      throw notFoundException("AI series not found")
    }
    return await toDto(row)
  }

  /** The workspace's AI series, newest first, keyset on the series id. Destinations of the whole page come from one query. */
  async list(input: {
    cursor?: string | null
    limit?: number
    workspaceId: string
  }): Promise<AiSeriesPage> {
    const { workspaceId } = input
    const limit = Math.min(
      input.limit ?? AI_SERIES_PAGE_DEFAULT,
      AI_SERIES_PAGE_MAX,
    )
    const rows = await repository.listByWorkspace({
      cursor: input.cursor,
      limit: limit + 1,
      workspaceId,
    })
    const page = rows.slice(0, limit)
    const targets = await socialPostRepository.listTargets({
      postIds: page.map((row) => row.socialPostId),
      workspaceId,
    })
    const items = await Promise.all(
      page.map((row) =>
        toDto(
          row,
          targets
            .filter((target) => target.socialPostId === row.socialPostId)
            .map((target) => target.destinationId),
        ),
      ),
    )
    const last = page.at(-1)
    return {
      items,
      ...(rows.length > limit && last ? { nextCursor: last.id } : {}),
    }
  }

  /**
   * Edits the topic, the schedule or the destinations of a series that has not
   * ended. Every check runs before the first write, so a refused edit changes
   * nothing. An edit adds one to the fence, so a worker preparing the old
   * version can no longer settle it. The claim itself stays while the slot
   * stays (the worker is still running, a second claim would pay twice, and
   * the retry count must not start over); that worker calls `releaseClaim`
   * when its settle fails, so the next scan prepares the run with the new
   * version at once. Only a schedule edit that moves the slot clears the
   * claim and resets the retry count. A
   * new schedule moves the next run to its first slot after the later of now
   * and the last slot already accounted for. If a person moves the time of day
   * after a run for that day was prepared, the new time may make a second post
   * that day: that is accepted.
   * Destinations are saved through the template post (they are checked there)
   * in the same transaction as the rest, under the post and series locks.
   */
  async update(
    input: SeriesRef & {
      destinationIds?: readonly string[]
      /** A BCP-47 code (already checked), or null for the page's; omitted: unchanged. */
      language?: string | null
      schedule?: unknown
      topic?: string
    },
  ): Promise<AiSeriesDto> {
    const { workspaceId } = input
    const current = await repository.findById(input)
    if (!current) {
      throw notFoundException("AI series not found")
    }
    if (current.endedAt) {
      throw endedError()
    }
    // Only what really changes is written: an edit that changes nothing must
    // not add to the fence, or a worker already paid for the AI would lose its
    // run and the next claim would pay again.
    const requestedTopic =
      input.topic === undefined ? undefined : cleanTopic(input.topic)
    const requestedSchedule =
      input.schedule === undefined ? undefined : parseSchedule(input.schedule)
    const requestedDestinations =
      input.destinationIds === undefined
        ? undefined
        : cleanDestinations(input.destinationIds)
    const topic =
      requestedTopic === current.aiTopic ? undefined : requestedTopic
    const language =
      input.language === undefined || input.language === current.language
        ? undefined
        : input.language
    const schedule =
      requestedSchedule &&
      scheduleKey(requestedSchedule) === scheduleKey(current.aiSchedule)
        ? undefined
        : requestedSchedule
    const destinationIds =
      requestedDestinations &&
      sameSet(requestedDestinations, await destinationIdsOf(current))
        ? undefined
        : requestedDestinations
    if (!(topic || schedule || destinationIds || language !== undefined)) {
      return await toDto(current)
    }
    if (schedule) {
      firstSlotOrThrow(
        { aiSchedule: schedule, rule: current.rule },
        afterOf(current, await recurrenceRepository.selectDbNow()),
      )
    }
    const applySeriesEdit = async (tx: DatabaseClient): Promise<void> => {
      const recurrence = await lockSeries(tx, current)
      if (!recurrence) {
        throw notFoundException("AI series not found")
      }
      if (recurrence.endedAt) {
        throw endedError()
      }
      const now = await recurrenceRepository.selectDbNow(tx)
      const after = afterOf(recurrence, now)
      const nextRunAt = schedule
        ? firstSlotOrThrow(
            { aiSchedule: schedule, rule: recurrence.rule },
            after,
          )
        : recurrence.nextRunAt
      const slotMoved = nextRunAt?.getTime() !== recurrence.nextRunAt?.getTime()
      const patch: SocialPostRecurrencePatch = {
        aiPrepareFence: recurrence.aiPrepareFence + 1,
        // The claim on the run at the same slot stays: its worker is still
        // paying for the AI, and a second claim now would pay twice. The
        // retry count only starts over for a slot that moved.
        ...(slotMoved
          ? { aiPrepareAttempts: 0, aiPrepareLeaseExpiresAt: null }
          : {}),
        ...(topic === undefined ? {} : { aiTopic: topic }),
        ...(language === undefined ? {} : { language }),
        ...(schedule
          ? {
              accountedThroughAt: after,
              aiSchedule: schedule,
              nextRunAt,
              rule: carrierRule({
                now,
                schedule,
                timezone: recurrence.rule.timezone,
              }),
            }
          : {}),
      }
      await recurrenceRepository.update({ id: recurrence.id, patch }, tx)
    }
    if (destinationIds) {
      // The destinations, the settings and the fence commit together, under
      // the post lock then the series lock: an ended series or a refused
      // schedule leaves the destinations as they were.
      await socialPostService.updateTemplateDestinations({
        afterWrite: applySeriesEdit,
        destinationIds,
        id: current.socialPostId,
        workspaceId,
      })
    } else {
      await db.transaction(applySeriesEdit)
    }
    return await this.get(input)
  }

  /** Stops preparing runs until resumed; the slots in between are not made up. Pausing a paused series changes nothing. */
  async pause(input: SeriesRef): Promise<AiSeriesDto> {
    await withSeries(input, async (tx, recurrence) => {
      if (recurrence.endedAt) {
        throw endedError()
      }
      if (recurrence.pausedAt) {
        return
      }
      await recurrenceRepository.update(
        {
          id: recurrence.id,
          patch: {
            aiPrepareFence: recurrence.aiPrepareFence + 1,
            pausedAt: await recurrenceRepository.selectDbNow(tx),
          },
        },
        tx,
      )
    })
    return await this.get(input)
  }

  /**
   * Starts again from the first slot after the later of now and the last slot
   * already accounted for: a run that was prepared before the pause (and may
   * still lie ahead) is not made again, and one that came due during the pause
   * is not made up.
   */
  async resume(input: SeriesRef): Promise<AiSeriesDto> {
    await withSeries(input, async (tx, recurrence) => {
      if (recurrence.endedAt) {
        throw endedError()
      }
      if (!recurrence.pausedAt) {
        return
      }
      const now = await recurrenceRepository.selectDbNow(tx)
      const after = afterOf(recurrence, now)
      const nextRunAt = firstSlotAfter(recurrence, after)
      await recurrenceRepository.update(
        {
          id: recurrence.id,
          patch: {
            accountedThroughAt: after,
            aiPrepareAttempts: 0,
            aiPrepareFence: recurrence.aiPrepareFence + 1,
            aiPrepareLeaseExpiresAt: null,
            endedAt: nextRunAt ? null : now,
            nextRunAt,
            pausedAt: null,
          },
        },
        tx,
      )
    })
    return await this.get(input)
  }

  /** Ends the series for good (its posts stay). Ending an ended series returns it as it is. */
  async end(input: SeriesRef): Promise<AiSeriesDto> {
    await withSeries(input, async (tx, recurrence) => {
      if (recurrence.endedAt) {
        return
      }
      await recurrenceRepository.update(
        {
          id: recurrence.id,
          patch: {
            aiPrepareAttempts: 0,
            aiPrepareFence: recurrence.aiPrepareFence + 1,
            aiPrepareLeaseExpiresAt: null,
            endedAt: await recurrenceRepository.selectDbNow(tx),
            nextRunAt: null,
            pausedAt: null,
          },
        },
        tx,
      )
    })
    return await this.get(input)
  }

  /** The ledger of the series, newest slot first, keyset on `(occurrenceAt, id)`. */
  async listRuns(
    input: SeriesRef & {
      cursor?: { id: string; occurrenceAt: string } | null
      limit?: number
    },
  ): Promise<AiSeriesRunPage> {
    const { workspaceId } = input
    if (!(await repository.findById(input))) {
      throw notFoundException("AI series not found")
    }
    const limit = Math.min(
      input.limit ?? RECURRENCE_OCCURRENCES_PAGE_DEFAULT,
      RECURRENCE_OCCURRENCES_PAGE_MAX,
    )
    const rows = await recurrenceRepository.listLedger({
      cursor: input.cursor
        ? {
            id: input.cursor.id,
            occurrenceAt: new Date(input.cursor.occurrenceAt),
          }
        : null,
      limit: limit + 1,
      recurrenceId: input.id,
      workspaceId,
    })
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    const needing = await repository.postsNeedingMedia({
      socialPostIds: page.flatMap((row) =>
        row.outcome === "prepared" && row.socialPostId
          ? [row.socialPostId]
          : [],
      ),
      workspaceId,
    })
    return {
      items: page.map((row) => ({
        errorCode: row.errorCode,
        id: row.id,
        needsMedia: row.socialPostId ? needing.has(row.socialPostId) : false,
        outcome: row.outcome,
        slot: row.occurrenceAt,
        socialPostId: row.socialPostId,
      })),
      ...(rows.length > limit && last
        ? {
            nextCursor: {
              id: last.id,
              occurrenceAt: last.occurrenceAt.toISOString(),
            },
          }
        : {}),
    }
  }

  // ---- preparation ------------------------------------------------------------

  /**
   * Takes the runs that are due for preparation (their slot is within the
   * series' lead time) and gives each to exactly one caller: the claim is one
   * conditional UPDATE under `FOR UPDATE SKIP LOCKED`, so two workers never
   * get the same run. The claim lasts {@link AI_SERIES_PREPARE_LEASE_MS}; a
   * worker that dies leaves the run to be taken again with a higher `attempt`.
   * A run whose slot has already passed cannot be approved in time, so it is
   * written to the ledger as `missed` and the series moves on instead of
   * waiting forever; it is never returned. That happens after the claim has
   * committed, in its own transaction and in the lock order of every other
   * series path (template post, then series). Paused and ended series, and
   * every copy series, are never returned.
   */
  async claimDuePreparations(limit: number): Promise<ClaimedPreparation[]> {
    const claimed = await db.transaction(
      async (tx) =>
        await repository.claimDue(
          { leaseMs: AI_SERIES_PREPARE_LEASE_MS, limit },
          tx,
        ),
    )
    if (claimed.length === 0) {
      return []
    }
    const now = await recurrenceRepository.selectDbNow()
    const runs: ClaimedPreparation[] = []
    for (const row of claimed) {
      const slot = row.nextRunAt
      if (!slot) {
        continue
      }
      if (slot.getTime() > now.getTime()) {
        runs.push({
          attempt: row.aiPrepareAttempts,
          fence: row.aiPrepareFence,
          leaseToken: row.leaseToken,
          recurrenceId: row.id,
          slot,
          workspaceId: row.workspaceId,
        })
        continue
      }
      await db.transaction(
        async (tx) =>
          await this.settleRunInTx(tx, {
            errorCode: null,
            fence: row.aiPrepareFence,
            outcome: "missed",
            recurrenceId: row.id,
            slot,
            socialPostId: null,
            workspaceId: row.workspaceId,
          }),
      )
    }
    return runs
  }

  /**
   * What a worker needs to prepare a claimed run, or `null` when the claim is
   * no longer the series' (an edit, a pause or an end changed the fence, the
   * slot moved, the series is gone). Read before the AI is paid for; the
   * fence is checked again when the run is settled. `recorded`: the run
   * already has its ledger row (a rerun after a crash): the caller must pay
   * nothing and only move the series on.
   */
  async findClaimedRun(
    claim: Pick<
      ClaimedPreparation,
      "fence" | "recurrenceId" | "slot" | "workspaceId"
    >,
  ): Promise<
    (AiSeriesDto & { memory: AiSeriesMemory; recorded: boolean }) | null
  > {
    const row = await repository.findById({
      id: claim.recurrenceId,
      workspaceId: claim.workspaceId,
    })
    if (
      !row ||
      row.endedAt ||
      row.pausedAt ||
      row.aiPrepareFence !== claim.fence ||
      row.nextRunAt?.getTime() !== claim.slot.getTime()
    ) {
      return null
    }
    const memory = aiSeriesMemorySchema.safeParse(row.aiMemory)
    return {
      ...(await toDto(row)),
      memory: memory.success
        ? memory.data
        : { angles: [], openings: [], productIds: [] },
      recorded: await repository.hasLedgerRow(
        { occurrenceAt: claim.slot, recurrenceId: row.id },
        db,
      ),
    }
  }

  /**
   * The job of a claim starts or goes on: extends the lease and, with
   * `countAttempt`, counts the attempt (a job counts it once, when it starts;
   * a delayed re-run of the same claim does not). Returns the claim to use from now on (the attempt it now is, the
   * new lease token), or `null` when the claim was superseded (a later claim,
   * an edit, a pause or an end): the job must stop without calling the AI, and
   * nothing was counted.
   */
  async renewClaim(
    claim: ClaimedPreparation,
    options: { countAttempt: boolean },
  ): Promise<ClaimedPreparation | null> {
    const renewed = await repository.renewClaim({
      countAttempt: options.countAttempt,
      fence: claim.fence,
      id: claim.recurrenceId,
      leaseMs: AI_SERIES_PREPARE_LEASE_MS,
      leaseToken: claim.leaseToken,
      workspaceId: claim.workspaceId,
    })
    return renewed
      ? {
          ...claim,
          attempt: options.countAttempt ? renewed.attempt : claim.attempt,
          leaseToken: renewed.leaseToken,
        }
      : null
  }

  /**
   * Gives up a claim (see {@link ClaimedPreparation.leaseToken}): clears its
   * lease so the run can be claimed again at once. A lease that is no longer
   * this claim's (settled, or taken again after it ran out) is left alone; the
   * result says whether it was released.
   * - `hold`: keep the lease for a while so the run is looked at again later,
   *   not on every scan. `frozen`: the workspace is frozen (trial over, owner
   *   blocked), {@link AI_SERIES_FROZEN_RECHECK_MS}. `aiBlocked`: the AI cannot
   *   work right now (day's limit, integration down),
   *   {@link AI_SERIES_AI_BLOCKED_RECHECK_MS}.
   * - `refundAttempt`: the job counted its attempt and then paid for nothing
   *   (the per-minute limit never let it through): give the attempt back.
   */
  async releaseClaim(input: {
    hold?: keyof typeof HOLD_MS
    leaseToken: string
    recurrenceId: string
    refundAttempt?: boolean
    workspaceId: string
  }): Promise<boolean> {
    return await repository.releaseClaim({
      holdMs: input.hold ? HOLD_MS[input.hold] : undefined,
      id: input.recurrenceId,
      leaseToken: input.leaseToken,
      refundAttempt: input.refundAttempt,
      workspaceId: input.workspaceId,
    })
  }

  /**
   * Locks the template post and the series (in the order of every series
   * path) in the caller's transaction and says where the claim stands, before
   * anything is written for the run: `live` (go on), `lost` (an edit, pause,
   * end or a later claim: write nothing) or `recorded` (the run already has a
   * ledger row: the caller must only move the series on, with
   * `settleRunInTx`, and pay nothing again).
   */
  async checkClaimInTx(
    tx: DatabaseClient,
    claim: Pick<
      ClaimedPreparation,
      "fence" | "recurrenceId" | "slot" | "workspaceId"
    >,
  ): Promise<"live" | "lost" | "recorded"> {
    const known = await repository.findById(
      { id: claim.recurrenceId, workspaceId: claim.workspaceId },
      tx,
    )
    const recurrence = known ? await lockSeries(tx, known) : null
    if (
      !recurrence ||
      recurrence.endedAt ||
      recurrence.nextRunAt?.getTime() !== claim.slot.getTime() ||
      recurrence.aiPrepareFence !== claim.fence
    ) {
      return "lost"
    }
    return (await repository.hasLedgerRow(
      { occurrenceAt: claim.slot, recurrenceId: recurrence.id },
      tx,
    ))
      ? "recorded"
      : "live"
  }

  /**
   * Records how a claimed run ended and moves the series to its next slot, in
   * the caller's transaction (the post it made is written there too).
   *
   * Lock order: the template post first, then the series, like every other
   * path that changes a series; the caller must not hold a series lock already.
   *
   * Only the claim's holder may settle: the series must be live, its next run
   * must still be this `slot`, and `fence` must still be the series' fence (any
   * claim or edit since changed it). `false` means the claim was lost, or the
   * run is already in the ledger. In that second case the series still moves
   * past the slot, so a ledger row that exists without the cursor having moved
   * heals itself instead of being claimed again every lease.
   */
  async settleRunInTx(
    tx: DatabaseClient,
    input: {
      errorCode: string | null
      facts?: AiSeriesRunFacts | null
      fence: number
      memory?: AiSeriesMemory
      outcome: "missed" | "prepared" | "prepareFailed"
      recurrenceId: string
      slot: Date
      socialPostId: string | null
      workspaceId: string
    },
  ): Promise<boolean> {
    const { slot, workspaceId } = input
    const known = await repository.findById(
      { id: input.recurrenceId, workspaceId },
      tx,
    )
    const recurrence = known ? await lockSeries(tx, known) : null
    if (
      !recurrence ||
      recurrence.endedAt ||
      recurrence.nextRunAt?.getTime() !== slot.getTime() ||
      recurrence.aiPrepareFence !== input.fence
    ) {
      return false
    }
    const ledger = await recurrenceRepository.insertLedgerRow(
      {
        errorCode: input.errorCode,
        localSlot: toLocalSlot(slot, recurrence.rule.timezone),
        occurrenceAt: slot,
        outcome: input.outcome,
        recurrenceId: recurrence.id,
        socialPostId: input.socialPostId,
        workspaceId,
        writtenFacts: input.facts ?? null,
      },
      tx,
    )
    const nextRunAt = firstSlotAfter(recurrence, slot)
    await recurrenceRepository.update(
      {
        expectedNextRunAt: slot,
        id: recurrence.id,
        patch: {
          accountedThroughAt: slot,
          aiPrepareAttempts: 0,
          aiPrepareLeaseExpiresAt: null,
          ...(ledger && input.memory ? { aiMemory: input.memory } : {}),
          ...(nextRunAt
            ? {}
            : { endedAt: await recurrenceRepository.selectDbNow(tx) }),
          nextRunAt,
          occurrenceCount:
            recurrence.occurrenceCount +
            (ledger && input.outcome === "prepared" ? 1 : 0),
        },
      },
      tx,
    )
    return ledger !== null
  }
}

export const aiSeriesService = new AiSeriesService()
