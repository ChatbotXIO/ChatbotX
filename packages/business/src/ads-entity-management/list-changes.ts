import { advertisingNetworks } from "@chatbotx.io/database/partials"
import {
  advertisingInventoryRepository,
  userRepository,
} from "@chatbotx.io/database/repositories"
import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import { ChatbotXException } from "../errors"
import {
  type ListChangesInput,
  type ListChangesOutput,
  listChangesInputSchema,
} from "./schema"
import { type AdsWriteActor, actorScopeOf } from "./write-claim"

const adsNetworkOf = (network: string) =>
  advertisingNetworks.safeParse(network).data ?? null

const DIGITS_ONLY = /^\d+$/
/** The largest id PostgreSQL's bigint holds: a larger cursor is ours to refuse, not the database's to fail on. */
const MAX_BIGINT = 9_223_372_036_854_775_807n

/** The cursor is the id of the last row of the page (ids are time-ordered), wrapped so a caller does not build one. */
const encodeCursor = (id: string): string =>
  btoa(JSON.stringify({ id })).replaceAll("+", "-").replaceAll("/", "_")

function decodeCursor(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(
      atob(raw.replaceAll("-", "+").replaceAll("_", "/")),
    )
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "id" in parsed &&
      typeof parsed.id === "string" &&
      DIGITS_ONLY.test(parsed.id) &&
      BigInt(parsed.id) <= MAX_BIGINT
    ) {
      return parsed.id
    }
  } catch {
    // falls through to the refusal below
  }
  throw new ChatbotXException("The cursor is not valid", "invalidCursor", 422)
}

/** The stored fields a filter names: both budgets answer to `budget` (and a budget refused before it was read). */
const storedFieldsOf = (field: NonNullable<ListChangesInput["field"]>) =>
  field === "budget" ? ["budget", "dailyBudget", "lifetimeBudget"] : [field]

/**
 * `ads.listChanges`: our own history of changes, newest first, from
 * `AdsChange` (never a call to a network). Filters by network, level, object,
 * ad account, state and time; paged by a keyset cursor, so a change made while
 * paging never repeats or skips a row.
 */
export async function listAdsChanges(
  raw: ListChangesInput & { workspaceId: string },
  /** `caller` is the authenticated actor; `canSeeActors` is true for a workspace superAdmin or an `adsAdmin` token. */
  options: { caller: AdsWriteActor; canSeeActors: boolean },
): Promise<ListChangesOutput> {
  const { workspaceId, ...rest } = raw
  const input = listChangesInputSchema.parse(rest)
  const caller = actorScopeOf(options.caller)
  // Others' identities stay with the admins: anyone else may filter by themselves only.
  if (
    !options.canSeeActors &&
    (input.actorId !== undefined || input.actorKind !== undefined) &&
    (input.actorId !== caller.actorId || input.actorKind !== caller.actorKind)
  ) {
    throw new ChatbotXException(
      "Only an administrator can read other people's changes",
      "forbidden",
      403,
    )
  }
  const afterId = input.cursor ? decodeCursor(input.cursor) : undefined
  const rows = await adsChangeRepository.listChanges({
    workspaceId,
    limit: input.limit + 1,
    ...(input.network === undefined ? {} : { network: input.network }),
    ...(input.level === undefined ? {} : { level: input.level }),
    ...(input.objectId === undefined ? {} : { objectKey: input.objectId }),
    ...(input.adAccountId === undefined
      ? {}
      : { adAccountKey: input.adAccountId }),
    ...(input.field === undefined
      ? {}
      : { fields: storedFieldsOf(input.field) }),
    ...(input.actorKind === undefined ? {} : { actorKind: input.actorKind }),
    ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
    ...(input.state === undefined ? {} : { state: input.state }),
    ...(input.from === undefined ? {} : { from: new Date(input.from) }),
    ...(input.to === undefined ? {} : { to: new Date(input.to) }),
    ...(afterId === undefined ? {} : { after: { id: afterId } }),
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  const labels = await advertisingInventoryRepository.findObjectLabels({
    workspaceId,
    objects: page.flatMap((row) => {
      const network = adsNetworkOf(row.network)
      return network === null
        ? []
        : [{ network, level: adsLevels.parse(row.level), key: row.objectKey }]
    }),
  })
  // Names are shown only to callers who may see who acted; others never cause the lookup.
  const memberNames = new Map(
    options.canSeeActors
      ? (
          await userRepository.listNames([
            ...new Set(
              page
                .filter((row) => row.actorKind === "member")
                .map((row) => row.actorId),
            ),
          ])
        ).map((user) => [user.id, user.name])
      : [],
  )
  const accounts = await advertisingInventoryRepository.listAccounts({
    workspaceId,
    includeDeleted: true,
  })
  const currencyOf = new Map(
    accounts.map((account) => [
      `${account.network}:${account.accountKey}`,
      account.currency,
    ]),
  )
  return {
    changes: page.map((row) => ({
      id: row.id,
      requestId: row.requestId,
      createdAt: row.createdAt.toISOString(),
      actor: {
        kind: row.actorKind,
        id:
          options.canSeeActors ||
          (row.actorKind === caller.actorKind && row.actorId === caller.actorId)
            ? row.actorId
            : null,
        name:
          row.actorKind === "member"
            ? (memberNames.get(row.actorId) ?? null)
            : null,
      },
      network: row.network,
      adAccountId: row.adAccountKey,
      currency:
        row.adAccountKey === null
          ? null
          : (currencyOf.get(`${row.network}:${row.adAccountKey}`) ?? null),
      level: adsLevels.parse(row.level),
      objectId: row.objectKey,
      objectName:
        labels.get(`${row.network}:${row.level}:${row.objectKey}`)?.name ??
        null,
      field: row.field,
      expected: row.expected,
      target: row.target,
      observed: row.observed,
      state: row.state,
      code: row.code,
      effectiveAt: row.effectiveAt?.toISOString() ?? null,
      vendorTaskId: row.vendorTaskId,
    })),
    nextCursor:
      rows.length > input.limit && last ? encodeCursor(last.id) : null,
  }
}
