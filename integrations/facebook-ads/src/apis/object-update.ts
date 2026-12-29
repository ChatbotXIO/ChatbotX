import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { facebookAdsGraphClient } from "../lib/http-client"

/** Meta's value that removes a campaign's `spend_cap` (Campaign reference, `spend_cap`). */
export const META_REMOVE_SPEND_CAP_VALUE = "922337203685478"

/** The fields of a campaign, ad set or ad this module changes with `POST /<id>`. */
export type MetaObjectFieldUpdate =
  | { name: string }
  | { daily_budget: string }
  | { lifetime_budget: string }
  | { spend_cap: string }
  | { start_time: string }
  | { end_time: string }
  | { bid_amount: string }

/**
 * `POST /<id>` with one field of a campaign, ad set or ad (the same node
 * endpoint at every level): the name, a budget, the campaign's spend cap or an ad set's bid or times (ISO-8601 text) in
 * the account currency's minor units (integer text). The caller reads back and
 * never retries: an unknown answer is looked at, not sent again.
 */
export function updateObjectFields(input: {
  accessToken: string
  objectId: string
  update: MetaObjectFieldUpdate
}): Promise<void> {
  const { accessToken, objectId, update } = input
  const endpoint = `${DEFAULT_API_VERSION}/${objectId}`

  return rescue(endpoint, async () => {
    await facebookAdsGraphClient.postJsonFields<unknown>(endpoint, {
      access_token: accessToken,
      ...update,
    })
  })
}
