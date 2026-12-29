import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import type { AdsEntityLive } from "../ads-analytics/network-adapter"
import {
  type BulkOperation,
  type BulkRow,
  percentBasisPoints,
} from "./entity-bulk-schema"
import {
  type EntityChange,
  type EntityChangeCode,
  normalizeScheduleTime,
} from "./entity-change-schema"
import { formatAmount, parseAmount } from "./spend-guard"

const NAME_TOKEN = "{name}"
const MAX_NAME_LENGTH = 400
const BASIS_POINTS_PER_UNIT = 10_000n
const HALF_UNIT = 5000n
const MS_PER_HOUR = 3_600_000
const HOURS_PER_DAY = 24

export type DerivedChange =
  | { kind: "change"; change: EntityChange }
  | { kind: "refused"; code: EntityChangeCode }

const invalidTarget = { kind: "refused", code: "invalidTarget" } as const

function renamed(live: AdsEntityLive, build: (name: string) => string) {
  if (live.name === null) {
    return invalidTarget
  }
  const built = build(live.name)
  // A name the operation does not touch is left exactly as it is (no trimming): it is then "already at its target", never a write.
  const name = built === live.name ? built : built.trim()
  return name === "" || name.length > MAX_NAME_LENGTH
    ? invalidTarget
    : ({ kind: "change", change: { kind: "rename", name } } as const)
}

/** The budget moved by a percentage of its value now, rounded half up to the currency's smallest unit. */
function budgetByPercent(
  percent: string,
  level: AdsLevel,
  live: AdsEntityLive,
): DerivedChange {
  if (level === "ad") {
    return { kind: "refused", code: "notSupported" }
  }
  if (!live.budget) {
    return {
      kind: "refused",
      code: level === "campaign" ? "budgetOnAdSets" : "budgetOnCampaign",
    }
  }
  const units = parseAmount(live.budget.amount, live.decimals)
  const basisPoints = percentBasisPoints(percent)
  if (units === null || basisPoints === null) {
    return invalidTarget
  }
  const target =
    (units * (BASIS_POINTS_PER_UNIT + basisPoints) + HALF_UNIT) /
    BASIS_POINTS_PER_UNIT
  return target <= 0n
    ? invalidTarget
    : {
        kind: "change",
        change: { kind: "budget", amount: formatAmount(target, live.decimals) },
      }
}

function shiftedSchedule(
  operation: Extract<BulkOperation, { kind: "shiftSchedule" }>,
  level: AdsLevel,
  live: AdsEntityLive,
): DerivedChange {
  if (level !== "adSet") {
    return { kind: "refused", code: "notSupported" }
  }
  const current =
    operation.edge === "start" ? live.schedule.startAt : live.schedule.endAt
  if (current === null) {
    // No end time (or none read): there is nothing to move from.
    return invalidTarget
  }
  const shiftHours = operation.days * HOURS_PER_DAY + operation.hours
  const at = normalizeScheduleTime(
    new Date(Date.parse(current) + shiftHours * MS_PER_HOUR).toISOString(),
  )
  return at === null
    ? invalidTarget
    : {
        kind: "change",
        change: { kind: "schedule", edge: operation.edge, at },
      }
}

/**
 * The explicit change one object gets from a bulk operation, worked out from
 * what the network shows now. Whatever the network or the guard rails say about
 * it is decided afterwards, on this change, by the same rules as a single
 * `ads.updateEntity`.
 */
export function deriveChange(
  operation: BulkOperation,
  level: AdsLevel,
  live: AdsEntityLive,
): DerivedChange {
  switch (operation.kind) {
    case "rename":
      return renamed(live, (name) =>
        operation.template.replaceAll(NAME_TOKEN, () => name),
      )
    case "findReplace":
      return renamed(live, (name) =>
        name.replaceAll(operation.find, () => operation.replace),
      )
    case "setBudget":
      return {
        kind: "change",
        change: { kind: "budget", amount: operation.amount },
      }
    case "changeBudgetPercent":
      return budgetByPercent(operation.percent, level, live)
    case "shiftSchedule":
      return shiftedSchedule(operation, level, live)
    default:
      return operation satisfies never
  }
}

/** What a change sets, apart from its value: two rows with the same object and the same class set the same thing. */
const changeClassOf = (change: EntityChange): string => {
  switch (change.kind) {
    case "removeSpendCap":
      return "spendCap"
    case "schedule":
      return `schedule:${change.edge}`
    default:
      return change.kind
  }
}

/**
 * The resource a row writes: the object that holds the value and the kind of
 * value. On Meta the holder is the object itself (a campaign budget sits on
 * the campaign; an ad set under it is refused before anything is sent), so
 * the object's id says it. A network whose budget is shared between objects
 * names the shared resource here instead.
 */
const resourceKeyOf = (row: Pick<BulkRow, "id" | "change">): string =>
  `${row.id}\u0000${changeClassOf(row.change)}`

/**
 * Rows that write the same resource: with different changes none is sent, with
 * equal changes only the first is (the resource is written once). The map is
 * row index to refusal.
 */
export function conflictingRows(
  rows: readonly Pick<BulkRow, "id" | "change">[],
): Map<number, "conflictingTargets"> {
  const byResource = new Map<string, number[]>()
  for (const [index, row] of rows.entries()) {
    const key = resourceKeyOf(row)
    byResource.set(key, [...(byResource.get(key) ?? []), index])
  }
  const refused = new Map<number, "conflictingTargets">()
  for (const indexes of byResource.values()) {
    const [first, ...rest] = indexes
    if (first === undefined || rest.length === 0) {
      continue
    }
    const firstChange = JSON.stringify(rows[first]?.change)
    const disagree = rest.some(
      (index) => JSON.stringify(rows[index]?.change) !== firstChange,
    )
    for (const index of disagree ? indexes : rest) {
      refused.set(index, "conflictingTargets")
    }
  }
  return refused
}
