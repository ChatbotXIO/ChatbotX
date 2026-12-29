import {
  createReadScope,
  type ReadFailure,
  type ReadScope,
} from "../ads-analytics/ad-performance-report-reads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { readMetaEntities } from "../ads-analytics/meta-entities"
import type { AdsEntity } from "../ads-analytics/network-adapter"
import {
  createReportRequestScope,
  type ReportingAccount,
  type ReportingSources,
  resolveReportingSources,
} from "../ads-analytics/reporting-sources"
import type { EntityStatusCode } from "./schema"

/** Meta object ids are digits; anything else is refused before any read. */
const META_OBJECT_ID = /^\d{1,32}$/
/** Accounts whose inventory is read at once, as the report reads them. */
const ACCOUNTS_AT_ONCE = 3

export type ResolvedMetaEntity = {
  entity: AdsEntity
  account: ReportingAccount
  scope: ReadScope
}

export type MetaResolution = {
  resolved: Map<string, ResolvedMetaEntity>
  refused: Map<string, EntityStatusCode>
}

/** What a failed read means for the ids it was about. */
export function codeOfReadFailure(failure: ReadFailure): {
  code: EntityStatusCode
  retryAfterSeconds?: number
} {
  switch (failure.status) {
    case "noCandidates":
      return { code: "reconnectRequired" }
    case "exhausted":
      return {
        code: failure.attempts.every(
          (attempt) => attempt.reason === "permissionMissing",
        )
          ? "permissionMissing"
          : "reconnectRequired",
      }
    case "blocked":
      return { code: "throttled" }
    case "stopped":
      return failure.category === "accountThrottled" ||
        failure.category === "appThrottled"
        ? {
            code: "throttled",
            ...(failure.retryAfterSeconds === undefined
              ? {}
              : { retryAfterSeconds: failure.retryAfterSeconds }),
          }
        : { code: "providerUnavailable" }
    case "tooLarge":
      return { code: "inventoryUnavailable" }
    default:
      return failure satisfies never
  }
}

const refuseAll = (
  ids: readonly string[],
  code: EntityStatusCode,
): MetaResolution => ({
  resolved: new Map(),
  refused: new Map(ids.map((id) => [id, code])),
})

/** Why the workspace has no account to look in. */
function noAccountCode(sources: ReportingSources): EntityStatusCode {
  if (sources.sources.length === 0) {
    return "notConnected"
  }
  return sources.sources.every(
    (source) => source.health === "reconnectRequired",
  )
    ? "reconnectRequired"
    : "inventoryUnavailable"
}

/**
 * Each id resolved to the workspace's own Meta ad account and to the requested
 * level, from that account's inventory at that level (`readMetaEntities`,
 * account-scoped: an id listed there belongs to that account). Only the
 * accounts the workspace's own connections list are read; the caller's input
 * names no account, and no id is ever read on its own to learn its owner.
 * An id found nowhere is `notFound`, or `inventoryUnavailable` when an
 * account could not be read or the account list is incomplete (fail closed:
 * the id may be ours, but it is not proven). Nothing is written here.
 */
export async function resolveMetaEntities(input: {
  workspaceId: string
  level: AdsLevel
  ids: readonly string[]
  /** Look in this ad account only (a recovery of a change pinned to it); an account the workspace no longer reaches makes every id `inventoryUnavailable`. */
  adAccountId?: string
}): Promise<MetaResolution> {
  const { workspaceId, level } = input
  const valid = input.ids.filter((id) => META_OBJECT_ID.test(id))
  const invalid = input.ids.filter((id) => !META_OBJECT_ID.test(id))
  const refused = new Map<string, EntityStatusCode>(
    invalid.map((id) => [id, "invalidId"]),
  )
  if (valid.length === 0) {
    return { resolved: new Map(), refused }
  }
  const resolvedSources = await resolveReportingSources(workspaceId)
  const pinned = input.adAccountId
  const sources =
    pinned === undefined
      ? resolvedSources
      : {
          ...resolvedSources,
          accounts: resolvedSources.accounts.filter(
            (account) => account.id === pinned,
          ),
        }
  if (pinned !== undefined && sources.accounts.length === 0) {
    return {
      resolved: new Map(),
      refused: new Map([
        ...refused,
        ...valid.map((id) => [id, "inventoryUnavailable" as const] as const),
      ]),
    }
  }
  if (sources.accounts.length === 0) {
    const none = refuseAll(valid, noAccountCode(sources))
    return {
      resolved: none.resolved,
      refused: new Map([...refused, ...none.refused]),
    }
  }
  const requestScope = createReportRequestScope()
  const wanted = new Set(valid)
  const resolved = new Map<string, ResolvedMetaEntity>()
  let incomplete = !sources.accountsComplete
  for (
    let start = 0;
    start < sources.accounts.length && resolved.size < wanted.size;
    start += ACCOUNTS_AT_ONCE
  ) {
    const accounts = sources.accounts.slice(start, start + ACCOUNTS_AT_ONCE)
    const reads = await Promise.all(
      accounts.map(async (account) => {
        const scope = createReadScope(
          { workspaceId, adAccountId: account.id },
          sources,
          requestScope,
        )
        const read = await readMetaEntities(
          { ...scope, currency: account.currency },
          level,
        )
        return { account, scope, read }
      }),
    )
    for (const { account, scope, read } of reads) {
      if (read.status !== "ok") {
        incomplete = true
        continue
      }
      for (const entity of read.value) {
        if (wanted.has(entity.id) && entity.level === level) {
          resolved.set(entity.id, { entity, account, scope })
        }
      }
    }
  }
  for (const id of valid) {
    if (!resolved.has(id)) {
      refused.set(id, incomplete ? "inventoryUnavailable" : "notFound")
    }
  }
  return { resolved, refused }
}

/** The resolved ids grouped by their account. */
export function byAccount(
  resolution: MetaResolution,
): { account: ReportingAccount; scope: ReadScope; ids: string[] }[] {
  const groups = new Map<
    string,
    { account: ReportingAccount; scope: ReadScope; ids: string[] }
  >()
  for (const [id, { account, scope }] of resolution.resolved) {
    const group = groups.get(account.id)
    if (group) {
      group.ids.push(id)
    } else {
      groups.set(account.id, { account, scope, ids: [id] })
    }
  }
  return [...groups.values()]
}
