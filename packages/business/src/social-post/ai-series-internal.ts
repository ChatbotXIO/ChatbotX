import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  socialPostAiSeriesRepository as repository,
  socialPostPublishRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import type { SocialPostRecurrenceModel } from "@chatbotx.io/database/types"
import {
  AI_SERIES_PREPARE_LEAD_HOURS,
  AI_SERIES_TOPIC_MAX_LENGTH,
  type AiSeriesSchedule,
  aiSeriesScheduleSchema,
  nextAiSeriesSlots,
} from "@chatbotx.io/utils/ai-series-schedule"
import type { RecurrenceRule } from "@chatbotx.io/utils/recurrence"
import { localDateOf } from "@chatbotx.io/utils/recurrence"
import {
  canonicalizeTimezone,
  isValidTimezone,
} from "@chatbotx.io/utils/timezone"
import {
  conflictException,
  notFoundException,
  validationException,
} from "../errors"
import { AI_SERIES_ENDED_CODE, type AiSeriesDto } from "./ai-series-types"
import { recurrenceStateOf } from "./recurrence-dto"
import { IDEMPOTENCY_KEY_CONFLICT_CODE } from "./service"

const UPCOMING_RUNS = 3

export type SeriesRef = { id: string; workspaceId: string }

/** Only `rule.timezone` of an AI series' stored rule means anything: the column is required, the schedule is `aiSchedule`. */
export const carrierRule = (props: {
  now: Date
  schedule: AiSeriesSchedule
  timezone: string
}): RecurrenceRule => ({
  end: { kind: "never" },
  frequency: "daily",
  interval: 1,
  startsOn: localDateOf(props.now, props.timezone),
  timeOfDay: props.schedule.time,
  timezone: props.timezone,
})

export const parseSchedule = (input: unknown): AiSeriesSchedule => {
  const parsed = aiSeriesScheduleSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw validationException(
      ["schedule", ...(issue?.path ?? [])].join("."),
      issue?.message ?? "The schedule is not valid",
    )
  }
  return parsed.data
}

export const cleanTopic = (input: string): string => {
  const topic = input.trim()
  if (!topic || topic.length > AI_SERIES_TOPIC_MAX_LENGTH) {
    throw validationException(
      "topic",
      `Give a topic of 1 to ${AI_SERIES_TOPIC_MAX_LENGTH} characters`,
    )
  }
  return topic
}

export const cleanDestinations = (ids: readonly string[]): string[] => {
  if (ids.length === 0) {
    throw validationException("destinations", "Choose at least one destination")
  }
  return [...new Set(ids)]
}

export const cleanTimezone = (timezone: string): string => {
  if (!isValidTimezone(timezone)) {
    throw validationException(
      "timezone",
      "Use an IANA time zone name, e.g. Asia/Ho_Chi_Minh",
    )
  }
  return canonicalizeTimezone(timezone)
}

export const scheduleKey = (schedule: unknown): string =>
  JSON.stringify(parseSchedule(schedule))

/**
 * A repeated idempotency key stands for one request: the same topic, schedule
 * and time zone returns the series, anything else is a conflict. Compared on
 * the parsed values, so the key order jsonb gives back does not matter.
 */
export const assertSameRequest = (
  row: Pick<
    SocialPostRecurrenceModel,
    "aiSchedule" | "aiTopic" | "language" | "rule"
  >,
  request: {
    language: string | null
    schedule: AiSeriesSchedule
    timezone: string
    topic: string
  },
): void => {
  if (
    row.aiTopic !== request.topic ||
    row.language !== request.language ||
    scheduleKey(row.aiSchedule) !== scheduleKey(request.schedule) ||
    row.rule.timezone !== request.timezone
  ) {
    throw conflictException(
      "This idempotency key was already used with a different request",
      IDEMPOTENCY_KEY_CONFLICT_CODE,
    )
  }
}

/**
 * The instant to look for the next slot after: never before the last slot that
 * is already accounted for. A pause, a resume or a schedule edit made after a
 * run was prepared (which may lie in the future, it is written 24 hours ahead)
 * must not make that same slot due again.
 */
export const afterOf = (
  row: Pick<SocialPostRecurrenceModel, "accountedThroughAt">,
  now: Date,
): Date =>
  row.accountedThroughAt && row.accountedThroughAt > now
    ? row.accountedThroughAt
    : now

export const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  new Set(a).size === new Set(b).size && a.every((id) => new Set(b).has(id))

export const endedError = () =>
  conflictException("The series has ended", AI_SERIES_ENDED_CODE)

export const firstSlotAfter = (
  row: Pick<SocialPostRecurrenceModel, "aiSchedule" | "rule">,
  after: Date,
): Date | null =>
  row.aiSchedule
    ? (nextAiSeriesSlots({
        after,
        count: 1,
        schedule: row.aiSchedule,
        timezone: row.rule.timezone,
      })[0] ?? null)
    : null

/** Locks the template post, then its series (the lock order of every series path); `null` when either is gone. */
export const lockSeries = async (
  tx: DatabaseClient,
  series: Pick<
    SocialPostRecurrenceModel,
    "id" | "socialPostId" | "workspaceId"
  >,
): Promise<SocialPostRecurrenceModel | null> => {
  const post = await socialPostPublishRepository.lockPost(
    { id: series.socialPostId, workspaceId: series.workspaceId },
    tx,
  )
  return post
    ? await repository.findById(
        { id: series.id, lock: true, workspaceId: series.workspaceId },
        tx,
      )
    : null
}

export const firstSlotOrThrow = (
  row: Pick<SocialPostRecurrenceModel, "aiSchedule" | "rule">,
  after: Date,
): Date => {
  const slot = firstSlotAfter(row, after)
  if (!slot) {
    throw validationException(
      "schedule",
      "No date of the schedule is in the future",
    )
  }
  return slot
}

/** Only the destination ids of the template post: one query, no hydration of the post. */
export const destinationIdsOf = async (
  row: Pick<SocialPostRecurrenceModel, "socialPostId" | "workspaceId">,
): Promise<string[]> => {
  const targets = await socialPostRepository.listTargets({
    postIds: [row.socialPostId],
    workspaceId: row.workspaceId,
  })
  return targets.map((target) => target.destinationId)
}

export const toDto = async (
  row: SocialPostRecurrenceModel,
  knownDestinationIds?: string[],
): Promise<AiSeriesDto> => {
  const { aiSchedule, aiTopic } = row
  if (!(aiSchedule && aiTopic)) {
    throw new Error("An AI series has no schedule or topic")
  }
  const state = recurrenceStateOf(row)
  return {
    destinationIds: knownDestinationIds ?? (await destinationIdsOf(row)),
    id: row.id,
    language: row.language,
    nextRunAt: row.nextRunAt,
    prepareLeadHours: AI_SERIES_PREPARE_LEAD_HOURS,
    schedule: aiSchedule,
    socialPostId: row.socialPostId,
    state,
    timezone: row.rule.timezone,
    topic: aiTopic,
    // From the series' own next run; nothing while it is paused or ended.
    upcoming:
      state === "active" && row.nextRunAt
        ? nextAiSeriesSlots({
            after: new Date(row.nextRunAt.getTime() - 1),
            count: UPCOMING_RUNS,
            schedule: aiSchedule,
            timezone: row.rule.timezone,
          })
        : [],
  }
}

export const withSeries = async (
  input: SeriesRef,
  run: (
    tx: DatabaseClient,
    recurrence: SocialPostRecurrenceModel,
  ) => Promise<void>,
): Promise<void> => {
  const current = await repository.findById(input)
  if (!current) {
    throw notFoundException("AI series not found")
  }
  await db.transaction(async (tx) => {
    const recurrence = await lockSeries(tx, current)
    if (!recurrence) {
      throw notFoundException("AI series not found")
    }
    await run(tx, recurrence)
  })
}
