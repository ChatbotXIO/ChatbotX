import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { type BoundedPages, fetchGraphPages } from "../lib/graph-pagination"

// ---------------------------------------------------------------------------
// Meta's advice for an ad account ("Cần cải thiện", stage 1 PR 7):
// `GET /act_<id>/recommendations` (Marketing API "Opportunity Score and
// Recommendations"). The answer is `data: [{ recommendations: [...] }]`; each
// item names the objects it is about (`object_ids`), a link into Ads Manager
// (`url`) and, in `recommendation_content`, the text (`body`) and the expected
// gain (`lift_estimate`, a sentence such as "Up to 3% more Traffic"). Only those
// fields and `type` are read; applying (`recommendation_signature`) is stage 3.
// No live answer has been seen yet: every field is optional and an unexpected
// item is dropped, never a failed read.
// ---------------------------------------------------------------------------

/** At most this many advice items are kept per account, each text cut to `MAX_TEXT_LENGTH`. */
const MAX_RECOMMENDATIONS = 200
const MAX_TEXT_LENGTH = 1000
const MAX_OBJECT_IDS = 100

const text = z
  .string()
  .optional()
  .catch(undefined)
  .transform((value) => (value ? value.slice(0, MAX_TEXT_LENGTH) : null))

const itemSchema = z
  .object({
    type: text,
    object_ids: z
      .array(z.union([z.string(), z.number()]))
      .optional()
      .catch(undefined),
    url: text,
    recommendation_content: z
      .object({ body: text, lift_estimate: text })
      .optional()
      .catch(undefined),
  })
  .transform((item) => ({
    type: item.type,
    objectIds: (item.object_ids ?? []).slice(0, MAX_OBJECT_IDS).map(String),
    url: item.url,
    body: item.recommendation_content?.body ?? null,
    liftEstimate: item.recommendation_content?.lift_estimate ?? null,
  }))

export type MetaRecommendation = z.output<typeof itemSchema>

const groupSchema = z.object({
  recommendations: z.array(z.unknown()).optional().catch(undefined),
})

/** The account's advice items that parse, each naming at least one object. */
export function getAccountRecommendations(input: {
  accessToken: string
  adAccountId: string
  shouldStop?: () => Promise<boolean>
}): Promise<BoundedPages<MetaRecommendation>> {
  const { accessToken, adAccountId, shouldStop } = input
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/recommendations`

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      { access_token: accessToken },
      { maxRows: MAX_RECOMMENDATIONS, shouldStop },
    )
    const items = data.flatMap((group) => {
      const parsed = groupSchema.safeParse(group)
      return parsed.success ? (parsed.data.recommendations ?? []) : []
    })
    const recommendations = items.flatMap((item) => {
      const parsed = itemSchema.safeParse(item)
      return parsed.success && parsed.data.objectIds.length > 0
        ? [parsed.data]
        : []
    })
    return {
      data: recommendations.slice(0, MAX_RECOMMENDATIONS),
      truncated: truncated || recommendations.length > MAX_RECOMMENDATIONS,
    }
  })
}
