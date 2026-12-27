import type { AdsApprovalCategory } from "@chatbotx.io/database/partials"
import type { BulkRow } from "./entity-bulk-schema"
import type { EntityChange } from "./entity-change-schema"
import { NO_SPEND_CAP } from "./entity-change-schema"
import { parseAmount } from "./spend-guard"

/** The widest an amount carries (`amountText` takes at most six decimals). */
const MAX_AMOUNT_DECIMALS = 6

/**
 * Which approval category a field change falls under, decided from the input
 * alone (before anything is read from the network).
 *
 * Money: a budget, a spend cap or a bid that is not provably lowered, removing
 * a spend cap, and any schedule change. The proof of a lowering is `expected` (what the caller
 * saw) against the target: the write compares `expected` with the live value
 * and refuses `stale` when they differ, so an `expected` that is not true can
 * only get the change refused, never a raise through. A cap set where there is
 * none (`expected` `none`) lowers what may be spent. A schedule change is money
 * in either direction (a later end or an earlier start lengthens the run, a
 * shorter run raises a lifetime budget's daily rate). Only a rename is not covered.
 */
export function categoryOfChange(
  change: EntityChange,
  expected: string | undefined,
): AdsApprovalCategory | null {
  switch (change.kind) {
    case "rename":
      return null
    case "schedule":
    case "removeSpendCap":
      return "money"
    case "spendCap":
      if (expected === NO_SPEND_CAP) {
        return null
      }
      return isLowering(change.amount, expected) ? null : "money"
    case "budget":
    case "bid":
      return isLowering(change.amount, expected) ? null : "money"
    default:
      return change satisfies never
  }
}

function isLowering(target: string, expected: string | undefined): boolean {
  if (expected === undefined) {
    return false
  }
  const targetUnits = parseAmount(target, MAX_AMOUNT_DECIMALS)
  const expectedUnits = parseAmount(expected, MAX_AMOUNT_DECIMALS)
  return (
    targetUnits !== null &&
    expectedUnits !== null &&
    targetUnits < expectedUnits
  )
}

/** A bulk call is covered when any of its rows is. */
export const categoryOfBulk = (
  rows: readonly Pick<BulkRow, "change" | "expected">[],
): AdsApprovalCategory | null =>
  rows.some((row) => categoryOfChange(row.change, row.expected) === "money")
    ? "money"
    : null

/** Turning objects on starts spending; turning them off never does. */
export const categoryOfStatus = (
  status: "active" | "paused",
): AdsApprovalCategory | null => (status === "active" ? "money" : null)
