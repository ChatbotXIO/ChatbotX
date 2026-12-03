import type {
  Budget as MetaBudget,
  BudgetInput as MetaBudgetInput,
} from "@chatbotx.io/integration-meta-business-agent"
import { withCache } from "@chatbotx.io/redis"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import {
  type BUDGET_SCOPES,
  type BUDGET_UNITS,
  BUDGET_WINDOW_DAYS,
  type BUDGET_WINDOWS,
  spanInDays,
} from "./constants"
import {
  isMetaBusinessAgentFailure,
  metaBusinessAgentBudgetChangedException,
  metaBusinessAgentBudgetInvalidException,
  metaBusinessAgentOutcomeUnknownException,
  metaBusinessAgentUnavailableException,
} from "./errors"
import {
  callMeta,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  overviewCacheOptions,
  portfolioCacheKey,
  requireTarget,
  runLockedWrite,
} from "./runtime"
import type { BudgetOwner, MetaBusinessAgentTarget } from "./target"

export type BudgetUnit = (typeof BUDGET_UNITS)[number]
export type BudgetScope = (typeof BUDGET_SCOPES)[number]
export type BudgetWindow = (typeof BUDGET_WINDOWS)[number]

type MetaBudgetUnit = MetaBudget["unit_type"]
type MetaBudgetWindow = MetaBudget["time_window"]

const UNIT_BY_META: Record<MetaBudgetUnit, BudgetUnit> = {
  token: "tokens",
  ai_turn: "aiReplies",
}
const META_BY_UNIT: Record<BudgetUnit, MetaBudgetUnit> = {
  tokens: "token",
  aiReplies: "ai_turn",
}
/** Tokens count across the whole portfolio; AI replies count per conversation. */
const SCOPE_BY_UNIT: Record<BudgetUnit, BudgetScope> = {
  tokens: "businessPortfolio",
  aiReplies: "perConversation",
}
const WINDOW_BY_META: Record<MetaBudgetWindow, BudgetWindow> = {
  one_day: "1d",
  seven_days: "7d",
  fourteen_days: "14d",
  thirty_days: "30d",
}
const META_BY_WINDOW: Record<BudgetWindow, MetaBudgetWindow> = {
  "1d": "one_day",
  "7d": "seven_days",
  "14d": "fourteen_days",
  "30d": "thirty_days",
}

export type BudgetRow = {
  id: string
  unit: BudgetUnit
  scope: BudgetScope
  window: BudgetWindow
  limit: number
  startDate: string | null
  endDate: string | null
}

/** A row to save: with an `id` it keeps that budget, without one it is new. */
export type BudgetInputRow = {
  id?: string
  unit: BudgetUnit
  window: BudgetWindow
  limit: number
  startDate?: string | null
  endDate?: string | null
}

export type UpdateBudgetInput = {
  expectedVersion: string
  budgets: BudgetInputRow[]
}

export type AvailableBudgets = {
  state: "available"
  appliesTo: "businessPortfolio"
  portfolioName: string | null
  /** A hash of the canonical set, for the optimistic check on save. */
  version: string
  budgets: BudgetRow[]
}
/** The business portfolio could not be found, so there is nothing to show or edit. */
export type UnavailableBudgets = {
  state: "unavailable"
  reason: "portfolioUnknown"
}
export type BudgetState = AvailableBudgets | UnavailableBudgets

export type SavedBudgets = AvailableBudgets & {
  /** False when the set read back differs from what was sent (edited elsewhere meanwhile). */
  savedAsSent: boolean
}

/** How long the portfolio behind a number is remembered. */
const PORTFOLIO_CACHE_TTL_SECONDS = 24 * 60 * 60
const DATE_FORMAT = /^(\d{4})-(\d{2})-(\d{2})$/

/** What is cached about the portfolio: never the token. */
type CachedPortfolio = { portfolioId: string; portfolioName: string | null }

/**
 * The lookup crosses into the channel's own client, whose failures are not Meta
 * agent failures (a `WhatsappException`): anything that is not one is logged and
 * becomes the plain "service unavailable" error instead of leaking out raw.
 */
const findOwnerOrUnavailable = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<CachedPortfolio | null> => {
  try {
    return await callMeta("read", () =>
      request.gateway.findBudgetOwner({
        accessToken: target.accessToken,
        accountId: target.accountId,
      }),
    )
  } catch (err) {
    if (err instanceof ChatbotXException) {
      throw err
    }
    logger.warn(
      { err, inboxId: request.inboxId },
      "Could not look up the Meta Business Agent business portfolio",
    )
    throw metaBusinessAgentUnavailableException()
  }
}

/**
 * The portfolio Meta bills the agent to. Our own data names it when it can;
 * otherwise Meta is asked once per day per number and the answer is kept under
 * the number's cache tag. `null` means no source yields an id.
 */
export const resolveBudgetOwner = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<BudgetOwner | null> => {
  if (target.budgetOwner) {
    return target.budgetOwner
  }
  const found = await withCache<CachedPortfolio | null>(
    portfolioCacheKey(request.inboxId),
    () => findOwnerOrUnavailable(request, target),
    {
      ...overviewCacheOptions(request.inboxId),
      ttl: PORTFOLIO_CACHE_TTL_SECONDS,
    },
  )
  return found ? { ...found, accessToken: target.accessToken } : null
}

const toBudgetRow = (meta: MetaBudget): BudgetRow => {
  const unit = UNIT_BY_META[meta.unit_type]
  return {
    id: meta.budget_id,
    unit,
    scope: SCOPE_BY_UNIT[unit],
    window: WINDOW_BY_META[meta.time_window],
    limit: meta.max_budget,
    startDate: meta.start_date ?? null,
    endDate: meta.end_date ?? null,
  }
}

const compareRows = (left: BudgetRow, right: BudgetRow): number =>
  `${left.unit}|${left.window}|${left.startDate}|${left.endDate}|${left.id}`.localeCompare(
    `${right.unit}|${right.window}|${right.startDate}|${right.endDate}|${right.id}`,
  )

const VERSION_LENGTH = 16

const versionOf = async (budgets: BudgetRow[]): Promise<string> =>
  (
    await sha256Hex(
      JSON.stringify(
        [...budgets]
          .sort(compareRows)
          .map((row) => [
            row.id,
            row.unit,
            row.window,
            row.limit,
            row.startDate,
            row.endDate,
          ]),
      ),
    )
  ).slice(0, VERSION_LENGTH)

const toAvailable = async (
  owner: BudgetOwner,
  metaBudgets: MetaBudget[],
): Promise<AvailableBudgets> => {
  const budgets = metaBudgets.map(toBudgetRow)
  return {
    state: "available",
    appliesTo: "businessPortfolio",
    portfolioName: owner.portfolioName,
    version: await versionOf(budgets),
    budgets,
  }
}

const getBudget = async (
  request: MetaBusinessAgentRequest,
): Promise<BudgetState> => {
  const target = await requireTarget(request)
  const owner = await resolveBudgetOwner(request, target)
  if (!owner) {
    return { state: "unavailable", reason: "portfolioUnknown" }
  }
  return await callMeta("read", async () =>
    toAvailable(
      owner,
      (await request.gateway.getBudgets(credentialsOf(owner))).budgets,
    ),
  )
}

/** Budgets are called for the portfolio: its id stands where a number's id does. */
const credentialsOf = (owner: BudgetOwner) => ({
  entityId: owner.portfolioId,
  accessToken: owner.accessToken,
})

const isValidDate = (value: string): boolean => {
  const match = DATE_FORMAT.exec(value)
  if (!match) {
    return false
  }
  const [, year, month, day] = match.map(Number)
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1))
  return date.getUTCMonth() === (month ?? 1) - 1 && date.getUTCDate() === day
}

const uniquenessKey = (row: BudgetInputRow): string =>
  [
    row.unit,
    SCOPE_BY_UNIT[row.unit],
    row.window,
    row.startDate ?? "",
    row.endDate ?? "",
  ].join("|")

/** Meta's rules repeated locally (§A of the probe notes), so the form can show every problem at once. */
export const validateBudgets = (budgets: BudgetInputRow[]): string[] => {
  const problems: string[] = []
  const seen = new Set<string>()
  budgets.forEach((row, index) => {
    const label = `Limit ${index + 1}`
    if (!(Number.isInteger(row.limit) && row.limit >= 1)) {
      problems.push(`${label}: the limit must be a whole number of at least 1`)
    }
    const { startDate, endDate } = row
    for (const date of [startDate, endDate]) {
      if (date && !isValidDate(date)) {
        problems.push(`${label}: dates look like 2026-12-31`)
      }
    }
    if (startDate && !endDate) {
      problems.push(`${label}: a start date needs an end date`)
    }
    if (
      startDate &&
      endDate &&
      isValidDate(startDate) &&
      isValidDate(endDate)
    ) {
      if (endDate < startDate) {
        problems.push(`${label}: the end date is before the start date`)
      } else if (
        spanInDays(startDate, endDate) > BUDGET_WINDOW_DAYS[row.window]
      ) {
        problems.push(
          `${label}: the period is longer than its ${row.window} window`,
        )
      }
    }
    const key = uniquenessKey(row)
    if (seen.has(key)) {
      problems.push(
        `${label}: another limit already has the same unit, window and period`,
      )
    }
    seen.add(key)
  })
  return problems
}

const toMetaBudgetInput = (row: BudgetInputRow): MetaBudgetInput => ({
  ...(row.id ? { budget_id: row.id } : {}),
  unit_type: META_BY_UNIT[row.unit],
  time_window: META_BY_WINDOW[row.window],
  max_budget: row.limit,
  ...(row.startDate ? { start_date: row.startDate } : {}),
  ...(row.endDate ? { end_date: row.endDate } : {}),
})

/** Rows compared without ids: a new row gets its id from Meta. */
const contentKey = (
  row: Pick<BudgetRow, "unit" | "window" | "limit" | "startDate" | "endDate">,
) =>
  [
    row.unit,
    row.window,
    row.limit,
    row.startDate ?? "",
    row.endDate ?? "",
  ].join("|")

const isSameContent = (
  sent: BudgetInputRow[],
  stored: BudgetRow[],
): boolean => {
  const left = sent
    .map((row) =>
      contentKey({
        ...row,
        startDate: row.startDate ?? null,
        endDate: row.endDate ?? null,
      }),
    )
    .sort()
  const right = stored.map(contentKey).sort()
  return (
    left.length === right.length && left.every((key, i) => key === right[i])
  )
}

/**
 * Replaces the whole set, under the portfolio lock. The version check is best
 * effort: Meta has no conditional write, so an edit made in WhatsApp Manager
 * between our read and our POST can still be overwritten. The set is read back
 * after the POST, and an unknown outcome is settled by that read before anything
 * else is written.
 */
const updateBudget = async (
  request: MetaBusinessAgentRequest,
  input: UpdateBudgetInput,
): Promise<SavedBudgets> => {
  const problems = validateBudgets(input.budgets)
  if (problems.length > 0) {
    throw metaBusinessAgentBudgetInvalidException(problems.join("; "))
  }
  const target = await requireTarget(request)
  const owner = await resolveBudgetOwner(request, target)
  if (!owner) {
    throw metaBusinessAgentBudgetInvalidException(
      "the business portfolio of this number could not be found",
    )
  }
  const credentials = credentialsOf(owner)
  return await runLockedWrite(
    META_BUSINESS_AGENT_LOCKS.budget(owner.portfolioId),
    "write",
    async () => {
      const current = await toAvailable(
        owner,
        (await request.gateway.getBudgets(credentials)).budgets,
      )
      const knownIds = new Set(current.budgets.map((row) => row.id))
      if (
        current.version !== input.expectedVersion ||
        input.budgets.some(
          (row) => row.id !== undefined && !knownIds.has(row.id),
        )
      ) {
        throw metaBusinessAgentBudgetChangedException()
      }
      try {
        await request.gateway.setBudgets(
          credentials,
          input.budgets.map(toMetaBudgetInput),
        )
      } catch (error) {
        if (!(isMetaBusinessAgentFailure(error) && error.outcomeUnknown)) {
          throw error
        }
        logger.warn(
          { err: error, inboxId: request.inboxId },
          "A Meta Business Agent budget write has an unknown outcome; reading it back",
        )
      }
      let stored: AvailableBudgets
      try {
        stored = await toAvailable(
          owner,
          (await request.gateway.getBudgets(credentials)).budgets,
        )
      } catch (readError) {
        logger.warn(
          { err: readError, inboxId: request.inboxId },
          "Could not read the Meta Business Agent budgets back",
        )
        throw metaBusinessAgentOutcomeUnknownException()
      }
      return {
        ...stored,
        savedAsSent: isSameContent(input.budgets, stored.budgets),
      }
    },
  )
}

/** The AI usage limits of the business portfolio. */
export const metaBusinessAgentBudgetOperations = { getBudget, updateBudget }
