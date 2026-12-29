import {
  advertisingInventoryRepository,
  advertisingMutationRepository,
} from "@chatbotx.io/database/repositories"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { type AdsNetwork, adsAdapterOf } from "../ads-analytics/network-adapter"
import { logger } from "../logger"

/** What a write read back for one object, to store in the inventory. */
export type ObservedObject = {
  adAccountKey: string
  objectKey: string
  configuredStatus: string | null
  effectiveStatus: string | null
  observedAt: Date
}

/**
 * Stores what status writes read back in the inventory, through the fenced
 * writer (`advertisingMutationRepository.applyMutationResult`): a pass that
 * began reading after the read-back keeps its own newer values, and an older
 * pass cannot undo this. Only the columns the network's inventory reader reads
 * from the same fields are set (`inventoryStatusFields`). A failure is logged:
 * the next pass heals the row.
 */
export async function recordStatusInInventory(input: {
  workspaceId: string
  network: AdsNetwork
  level: AdsLevel
  objects: readonly ObservedObject[]
}): Promise<void> {
  const fieldsOf =
    adsAdapterOf(input.network)?.inventoryStatusFields ??
    ((observed) => ({ configuredStatus: observed.configuredStatus }))
  await recordFieldsInInventory({
    ...input,
    objects: input.objects.map((object) => ({
      adAccountKey: object.adAccountKey,
      objectKey: object.objectKey,
      observedAt: object.observedAt,
      fields: fieldsOf(object),
    })),
  })
}

type MutationFields = Parameters<
  typeof advertisingMutationRepository.applyMutationResult
>[0]["fields"]

/** What a read-back of a whole object stores (the fields a write read, one `observedAt`). */
export type ObservedFields = {
  adAccountKey: string
  objectKey: string
  observedAt: Date
  fields: Record<string, unknown>
}

/**
 * The fenced inventory write of `recordStatusInInventory`, for fields the caller
 * already chose. False when the write failed (logged; the next sync pass heals
 * it): a caller that lifts a fence on the stored value must wait then.
 */
export async function recordFieldsInInventory(input: {
  workspaceId: string
  network: AdsNetwork
  level: AdsLevel
  objects: readonly ObservedFields[]
}): Promise<boolean> {
  if (input.objects.length === 0) {
    return true
  }
  try {
    const accounts = await advertisingInventoryRepository.listAccounts({
      workspaceId: input.workspaceId,
    })
    const accountIdOf = new Map(
      accounts
        .filter((account) => account.network === input.network)
        .map((account) => [account.accountKey, account.id]),
    )
    for (const object of input.objects) {
      const advertisingAccountId = accountIdOf.get(object.adAccountKey)
      if (advertisingAccountId === undefined) {
        continue
      }
      const isApplied = await advertisingMutationRepository.applyMutationResult(
        {
          workspaceId: input.workspaceId,
          advertisingAccountId,
          level: input.level,
          key: object.objectKey,
          observedAt: object.observedAt,
          fields: object.fields as MutationFields,
        },
      )
      // A write the fence held back is not stored evidence.
      if (!isApplied) {
        return false
      }
    }
    return true
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId },
      "Ads write: the read-back was not stored in the inventory; the next sync pass will",
    )
    return false
  }
}
