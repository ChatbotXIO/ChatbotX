import {
  type AdsStatusWriteRow,
  adsAdapterOf,
} from "../ads-analytics/network-adapter"
import { auditService } from "../audit/service"
import {
  type GetEntityRecommendationsInput,
  type GetEntityRecommendationsOutput,
  getEntityRecommendationsInputSchema,
  type UpdateEntityStatusInput,
  type UpdateEntityStatusOutput,
  updateEntityStatusInputSchema,
} from "./schema"

type WorkspaceInput<T> = T & { workspaceId: string }

/** Who acts: the member's id for a builder call; a token call is attributed through its audit context. */
type Actor = { userId?: string }

const describeRow = (
  input: WorkspaceInput<UpdateEntityStatusInput>,
  row: AdsStatusWriteRow,
): string =>
  JSON.stringify({
    network: input.network,
    level: input.level,
    id: row.id,
    adAccountId: row.adAccountId,
    requested: input.status,
    outcome: row.outcome,
    code: row.code ?? null,
    before: row.before,
    after: {
      configuredStatus: row.configuredStatus,
      effectiveStatus: row.effectiveStatus,
    },
  })

/**
 * `ads.updateEntityStatus` (public and builder): the network adapter's status
 * handler, or every id refused with `notSupported` where the network has none
 * (Google and TikTok today). One audit entry per object, with what was read
 * before and after; never a token or a network answer.
 */
export async function updateAdsEntityStatus(
  raw: WorkspaceInput<UpdateEntityStatusInput>,
  actor: Actor = {},
): Promise<UpdateEntityStatusOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...updateEntityStatusInputSchema.parse(rest), workspaceId }
  const writer = adsAdapterOf(input.network)?.updateEntityStatus
  const rows: AdsStatusWriteRow[] = writer
    ? await writer(input)
    : input.ids.map((id) => ({
        id,
        outcome: "rejected",
        adAccountId: null,
        configuredStatus: null,
        effectiveStatus: null,
        code: "notSupported",
        before: null,
      }))
  await Promise.all(
    rows.map((row) =>
      auditService.record({
        action: "update",
        detail: `ads entity status: ${describeRow(input, row)}`,
        workspaceId,
        userId: actor.userId,
      }),
    ),
  )
  return { results: rows.map(({ before: _before, ...result }) => result) }
}

/** `ads.getEntityRecommendations`: the network's own advice for the objects, where its adapter reads it. */
export async function getAdsEntityRecommendations(
  raw: WorkspaceInput<GetEntityRecommendationsInput>,
): Promise<GetEntityRecommendationsOutput> {
  const { workspaceId, ...rest } = raw
  const input = {
    ...getEntityRecommendationsInputSchema.parse(rest),
    workspaceId,
  }
  const reader = adsAdapterOf(input.network)?.readRecommendations
  if (!reader) {
    return {
      results: input.ids.map((id) => ({
        id,
        adAccountId: null,
        state: "rejected",
        code: "notSupported",
        recommendations: [],
      })),
    }
  }
  return { results: await reader(input) }
}
