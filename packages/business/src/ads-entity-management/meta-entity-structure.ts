import { copyObject, deleteObject } from "@chatbotx.io/integration-facebook-ads"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import type {
  AdsEntityDeleteRow,
  AdsEntityDeleter,
  AdsEntityDuplicateRow,
  AdsEntityDuplicator,
  AdsEntityStructureHooks,
} from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import type { EntityChangeCode } from "./entity-change-schema"
import { isDeletedLive } from "./entity-structure-rows"
import type {
  DuplicateEntityCode,
  DuplicateEntityResult,
} from "./entity-structure-schema"
import { readLive } from "./meta-entity-change"
import { resolveMetaEntities } from "./meta-resolve"
import {
  metaInventoryStatusFields,
  reserveAndSend,
  type SendOutcome,
} from "./meta-status"
import { OBJECT_CHANGE_INTERVAL_SECONDS } from "./reservation"

/** What Meta shows an object after it was deleted (Ad reference, `effective_status`). */
const DELETED = "DELETED"

type Refused = Extract<SendOutcome<EntityChangeCode>, { kind: "refused" }>

const refusedWith = (
  code: EntityChangeCode,
  retryAfterSeconds?: number,
): Refused => ({
  kind: "refused",
  code,
  ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  releasable: true,
})

/** Bumps the account's report generation; false when it could not be (nothing is sent then). */
async function moveGeneration(adAccountId: string): Promise<boolean> {
  try {
    await bumpMutationGeneration("meta", adAccountId)
    return true
  } catch (err) {
    logger.warn({ err, adAccountId }, "Ads change: generation unavailable")
    return false
  }
}

async function moveGenerationAfter(adAccountId: string): Promise<void> {
  try {
    await bumpMutationGeneration("meta", adAccountId)
  } catch (err) {
    logger.error({ err, adAccountId }, "Ads change: generation not moved")
  }
}

const rejectedDelete = (
  id: string,
  code: AdsEntityDeleteRow["code"],
  extra: Partial<AdsEntityDeleteRow> = {},
): AdsEntityDeleteRow => ({
  id,
  outcome: "rejected",
  adAccountId: null,
  name: null,
  code,
  ...extra,
})

/** Runs with the slot held: the object is read again (gone since the first read: nothing to send), then the intent is stored. A refusal sends nothing and never throws. */
async function recheckBeforeSend(input: {
  read: () => Promise<Awaited<ReturnType<typeof readLive>>>
  prepared: AdsEntityStructureHooks["prepared"]
  adAccountId: string
}): Promise<Refused | null> {
  try {
    const again = await input.read()
    if (again.state !== "ok") {
      return refusedWith(again.code, again.retryAfterSeconds)
    }
    if (isDeletedLive(again.live)) {
      return refusedWith("notFound")
    }
    return (await input.prepared({ adAccountId: input.adAccountId }))
      ? null
      : refusedWith("providerUnavailable")
  } catch (err) {
    logger.warn({ err }, "Ads change: recheck failed; not sent")
    return refusedWith("providerUnavailable")
  }
}

/**
 * `ads.deleteEntity` for Meta (`DELETE /<id>`): the object is resolved to the
 * workspace's own account, read live (its name, and that it still exists), the
 * intent is stored with the object's 30 s slot held, ONE send runs and Meta's
 * `success` is the only thing that makes the row `deleted`. Never retried: a
 * send whose answer was lost is read back, and an object that is gone from the
 * complete list is `unverified` with `atTarget` (we cannot say our send did it).
 */
export const deleteMetaEntity: AdsEntityDeleter = async (
  { workspaceId, level, id },
  { prepared },
) => {
  const resolution = await resolveMetaEntities({
    workspaceId,
    level,
    ids: [id],
  })
  const resolved = resolution.resolved.get(id)
  if (!resolved) {
    return rejectedDelete(id, resolution.refused.get(id) ?? "notFound")
  }
  const adAccountId = resolved.account.id
  const read = await readLive(resolved, level, id)
  if (read.state !== "ok") {
    return rejectedDelete(id, read.code, {
      adAccountId,
      ...(read.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: read.retryAfterSeconds }),
    })
  }
  if (isDeletedLive(read.live)) {
    return rejectedDelete(id, "notFound", { adAccountId })
  }
  const name = read.live.name
  if (!(await moveGeneration(adAccountId))) {
    return rejectedDelete(id, "providerUnavailable", { adAccountId, name })
  }
  try {
    const outcome = await reserveAndSend<EntityChangeCode>(
      resolved.scope,
      id,
      async (accessToken) => {
        const answer = await deleteObject({ accessToken, objectId: id })
        if (!answer.isSuccess) {
          // Meta answered, but not with its success: unknown, read back.
          throw new Error("Meta did not confirm the delete")
        }
      },
      () =>
        recheckBeforeSend({
          read: () => readLive(resolved, level, id),
          prepared,
          adAccountId,
        }),
    )
    if (outcome.kind === "refused") {
      return rejectedDelete(id, outcome.code, {
        adAccountId,
        name,
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
    }
    if (outcome.kind === "sent") {
      return {
        id,
        outcome: "deleted",
        adAccountId,
        name,
        observedAt: new Date(),
        inventory: metaInventoryStatusFields({
          configuredStatus: DELETED,
          effectiveStatus: DELETED,
        }),
      }
    }
    return await rowAfterUnknownDelete({
      resolved,
      level,
      id,
      adAccountId,
      name,
    })
  } finally {
    await moveGenerationAfter(adAccountId)
  }
}

/** The answer of a delete whose own answer was lost: the object is read again, never deleted again. */
async function rowAfterUnknownDelete(input: {
  resolved: Parameters<typeof readLive>[0]
  level: Parameters<typeof readLive>[1]
  id: string
  adAccountId: string
  name: string | null
}): Promise<AdsEntityDeleteRow> {
  const { resolved, level, id, adAccountId, name } = input
  const back = await readLive(resolved, level, id)
  const shared = {
    id,
    outcome: "unverified" as const,
    adAccountId,
    name,
    retryAfterSeconds: OBJECT_CHANGE_INTERVAL_SECONDS,
  }
  if (back.state === "ok" && !isDeletedLive(back.live)) {
    return { ...shared, code: "writeUnconfirmed" }
  }
  if (back.state === "ok" || back.code === "notFound") {
    // Gone from a complete list: the delete happened, only its cause is unproven.
    return { ...shared, atTarget: true, observedAt: new Date() }
  }
  return { ...shared, code: "readBackFailed" }
}

const rejectedDuplicate = (
  id: string,
  code: DuplicateEntityCode,
  extra: Partial<DuplicateEntityResult> = {},
): AdsEntityDuplicateRow => ({
  id,
  outcome: "rejected",
  adAccountId: null,
  copyId: null,
  code,
  ...extra,
})

/**
 * `ads.duplicateEntity` for Meta (`POST /<id>/copies`): always `PAUSED`
 * (`META_COPY_STATUS_OPTION`), so a copy never starts spending and needs no
 * spend guard. A create-type call: sent ONCE under the source's 30 s slot, never
 * retried, and no read can tell a copy of ours from another, so a send whose
 * answer was lost stays `unverified` ("check Ads Manager for a copy").
 */
export const duplicateMetaEntity: AdsEntityDuplicator = async (
  { workspaceId, level, id, deepCopy },
  { decide, prepared },
) => {
  const resolution = await resolveMetaEntities({
    workspaceId,
    level,
    ids: [id],
  })
  const resolved = resolution.resolved.get(id)
  if (!resolved) {
    return rejectedDuplicate(id, resolution.refused.get(id) ?? "notFound")
  }
  const adAccountId = resolved.account.id
  const refusal = await decide?.({ adAccountId })
  if (refusal) {
    return rejectedDuplicate(id, refusal, { adAccountId })
  }
  if (!(await moveGeneration(adAccountId))) {
    return rejectedDuplicate(id, "providerUnavailable", { adAccountId })
  }
  let copyId: string | null = null
  try {
    const outcome = await reserveAndSend<EntityChangeCode>(
      resolved.scope,
      id,
      async (accessToken) => {
        const answer = await copyObject({
          accessToken,
          objectId: id,
          level,
          deepCopy,
        })
        if (answer.copiedId === null) {
          // A copy may exist but we cannot name it: unknown, never sent again.
          throw new Error("Meta did not name the copy")
        }
        copyId = answer.copiedId
      },
      async () =>
        (await prepared({ adAccountId }))
          ? null
          : refusedWith("providerUnavailable"),
    )
    if (outcome.kind === "refused") {
      return rejectedDuplicate(id, outcome.code, {
        adAccountId,
        retryAfterSeconds: outcome.retryAfterSeconds,
      })
    }
    if (outcome.kind === "sent" && copyId !== null) {
      return { id, outcome: "created", adAccountId, copyId }
    }
    return {
      id,
      outcome: "unverified",
      adAccountId,
      copyId: null,
      code: "writeUnconfirmed",
    }
  } finally {
    await moveGenerationAfter(adAccountId)
  }
}
