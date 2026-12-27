import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { admitBreakdownRead } from "./admission"
import { readMetaBreakdown } from "./meta-read"
import {
  type GetBreakdownInput,
  type GetBreakdownOutput,
  getBreakdownInputSchema,
} from "./schema"
import { unavailable } from "./unavailable"

/**
 * `ads.getBreakdown`: how an ad account, campaign, ad set or ad performed per
 * audience group (age, gender, country, placement, device), read live from the
 * network and cached for a few minutes. Reach is each row's own and is never
 * added up here or by the caller. Only Meta is read today; Google and TikTok
 * answer `networkNotSupported` without any call to them. A read that fails is
 * `coverage.unavailable`, never an empty list.
 */
export async function getAdsBreakdown(
  raw: GetBreakdownInput & { workspaceId: string },
): Promise<GetBreakdownOutput> {
  const { workspaceId, ...rest } = raw
  const input = getBreakdownInputSchema.parse(rest)
  if (input.network !== "meta") {
    return unavailable(input, "networkNotSupported")
  }
  const admission = await admitBreakdownRead({ workspaceId })
  if (!admission.admitted) {
    return unavailable(input, "throttled", admission.retryAfterSeconds)
  }
  try {
    return await readMetaBreakdown(workspaceId, input)
  } catch (err) {
    if (err instanceof ChatbotXException) {
      throw err
    }
    logger.warn(
      { err, workspaceId, network: input.network },
      "Ads breakdown read failed",
    )
    return unavailable(input, "providerUnavailable")
  }
}
