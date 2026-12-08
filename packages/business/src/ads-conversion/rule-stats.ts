import type { ConversionStatus } from "@chatbotx.io/database/partials"
import {
  conversionEventRepository,
  conversionStatRepository,
  userRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  type ConversionFailureCode,
  conversionFailureCodes,
  toConversionFailure,
} from "../conversions/failure"
import {
  localDateOf,
  MS_PER_DAY,
  shiftLocalDate,
} from "../conversions/local-days"
import {
  conversionActorSchema,
  resolveConversionActor,
} from "../conversions/schema"
import { readStatWindow } from "../conversions/stat-window"
import { adsConversionService } from "./service"

/** The window of the "sent / skipped in 30 days" figures of the rule list. */
export const RULE_STATS_DAYS = 30

export const conversionRuleStatSchema = z.object({
  ruleId: zodBigintAsString().describe("The Auto send rule (`ads.getRule`)."),
  sent: z
    .number()
    .int()
    .describe("Events of this rule that reached the platform, last 30 days."),
  skipped: z
    .number()
    .int()
    .describe(
      "Events not sent because of the customer or the setup (no ad click, destination not connected...), last 30 days.",
    ),
  failed: z
    .number()
    .int()
    .describe("Events the platform did not accept, last 30 days."),
  mainSkipReason: z
    .enum(conversionFailureCodes)
    .nullable()
    .describe(
      "Why most skipped events were skipped, from the rule's most recent skipped events; null when none were or the lookup timed out.",
    ),
  lastSentAt: z
    .date()
    .nullable()
    .describe("Last event sent, last 30 days; null when none or unknown."),
  lastEditor: conversionActorSchema.describe(
    "Who last saved the rule: a member, or `api` for a change made with an API token. Null for a rule saved before this was recorded or by a member who is gone.",
  ),
})
export type ConversionRuleStat = z.infer<typeof conversionRuleStatSchema>

type Counts = Pick<ConversionRuleStat, "sent" | "skipped" | "failed">

/** The outcomes the rule list counts; queued and processing events are not finished. */
const countKeyOfStatus: Partial<Record<ConversionStatus, keyof Counts>> = {
  sent: "sent",
  skipped: "skipped",
  failed: "failed",
}

const mostFrequent = (
  reasons: Map<ConversionFailureCode, number>,
): ConversionFailureCode | null =>
  [...reasons.entries()].sort(([, a], [, b]) => b - a)[0]?.[0] ?? null

/**
 * One entry per Auto send rule of the workspace: what its events came to in the
 * last 30 days and who last edited it. A rule without events reads all zeros.
 * The counts come from the daily totals plus today's raw rows (the one shared
 * `readStatWindow`, like Overview); the reason and the time of the last send are
 * read per rule from the newest raw rows under a statement timeout.
 */
export async function listRuleStats(
  workspaceId: string,
  now: Date = new Date(),
): Promise<ConversionRuleStat[]> {
  const [rules, [workspace]] = await Promise.all([
    adsConversionService.list({ workspaceId }),
    workspaceRepository.listTimezones([workspaceId]),
  ])
  const timezone = workspace?.timezone ?? "UTC"
  const todayLocal = localDateOf(now, timezone)
  const ruleIds = rules.map(({ id }) => id)
  const since = new Date(now.getTime() - RULE_STATS_DAYS * MS_PER_DAY)
  const [rows, editors] = await Promise.all([
    readStatWindow(
      {
        from: shiftLocalDate(todayLocal, -(RULE_STATS_DAYS - 1)),
        to: todayLocal,
        todayLocal,
        timezone,
      },
      {
        days: ({ since: from, until }) =>
          conversionStatRepository.aggregateByRule({
            workspaceId,
            since: from,
            until,
            ruleIds,
          }),
        today: (range) =>
          conversionEventRepository.aggregateLiveByRule({
            workspaceId,
            ...range,
            ruleIds,
          }),
      },
    ),
    userRepository.listNames([
      ...new Set(
        rules.flatMap((rule) =>
          rule.updatedVia === "member" && rule.updatedById
            ? [rule.updatedById]
            : [],
        ),
      ),
    ]),
  ])

  const counts = new Map<string, Counts>()
  for (const row of rows) {
    const key = countKeyOfStatus[row.status]
    if (key) {
      const tally = counts.get(row.ruleId) ?? { sent: 0, skipped: 0, failed: 0 }
      tally[key] += row.count
      counts.set(row.ruleId, tally)
    }
  }
  const idsWith = (key: keyof Counts) =>
    [...counts].flatMap(([id, tally]) => (tally[key] > 0 ? [id] : []))
  const details = await conversionEventRepository.summarizeRuleDetails({
    workspaceId,
    since,
    skippedRuleIds: idsWith("skipped"),
    sentRuleIds: idsWith("sent"),
  })

  const skipReasons = new Map<string, Map<ConversionFailureCode, number>>()
  for (const row of details.skipReasons) {
    const code = toConversionFailure({
      status: "skipped",
      statusReason: row.statusReason,
      errorCode: null,
    })?.code
    if (code) {
      const reasons = skipReasons.get(row.ruleId) ?? new Map()
      reasons.set(code, (reasons.get(code) ?? 0) + row.count)
      skipReasons.set(row.ruleId, reasons)
    }
  }
  const lastSent = new Map(
    details.lastSent.map(({ ruleId, sentAt }) => [ruleId, sentAt]),
  )
  const names = new Map(editors.map(({ id, name }) => [id, name]))

  return rules.map((rule) => {
    const tally = counts.get(rule.id) ?? { sent: 0, skipped: 0, failed: 0 }
    return {
      ruleId: rule.id,
      ...tally,
      mainSkipReason: mostFrequent(skipReasons.get(rule.id) ?? new Map()),
      lastSentAt: lastSent.get(rule.id) ?? null,
      lastEditor: resolveConversionActor(
        rule.updatedVia,
        rule.updatedById ? (names.get(rule.updatedById) ?? null) : null,
      ),
    }
  })
}
