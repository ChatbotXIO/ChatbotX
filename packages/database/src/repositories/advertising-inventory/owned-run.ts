import { and, eq } from "../../client"
import type { AdvertisingSyncKind } from "../../partials"
import { advertisingSyncStateModel } from "../../schema"

export type ClaimedRun = {
  workspaceId: string
  advertisingAccountId: string
  /** Which of the account's sync-state rows this run owns (the inventory's unless said). */
  kind?: AdvertisingSyncKind
  claimToken: string
  generation: number
  now: Date
}

/** A sync-state row the worker owns: token on the row, running, same generation. */
export const ownedRunCondition = (pass: ClaimedRun) =>
  and(
    eq(
      advertisingSyncStateModel.advertisingAccountId,
      pass.advertisingAccountId,
    ),
    eq(advertisingSyncStateModel.kind, pass.kind ?? "inventory"),
    eq(advertisingSyncStateModel.claimToken, pass.claimToken),
    eq(advertisingSyncStateModel.status, "running"),
    eq(advertisingSyncStateModel.currentGeneration, pass.generation),
  )
