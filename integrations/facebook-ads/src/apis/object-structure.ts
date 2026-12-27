import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { facebookAdsGraphClient } from "../lib/http-client"

/**
 * `DELETE /<id>` of a campaign, ad set or ad (Marketing API: "Deleting"
 * sections of the Ad Campaign Group, Ad Set and Ad references). Meta answers
 * `{ "success": true }`; a deleted object cannot be restored through the API.
 * Never retried by the caller: an unknown answer is read back, not sent again.
 * Returns what Meta said, so the caller can tell a refusal from an answer it
 * cannot read.
 */
export function deleteObject(input: {
  accessToken: string
  objectId: string
}): Promise<{ isSuccess: boolean }> {
  const { accessToken, objectId } = input
  const endpoint = `${DEFAULT_API_VERSION}/${objectId}`

  return rescue(endpoint, async () => {
    try {
      const answer = await facebookAdsGraphClient.delete<unknown>(endpoint, {
        searchParams: { access_token: accessToken },
      })
      return { isSuccess: deleteAnswerSchema.safeParse(answer).success }
    } catch (error) {
      // A success status whose body cannot be read: the delete may have happened, so this is not a refusal.
      if (error instanceof SyntaxError) {
        return { isSuccess: false }
      }
      throw error
    }
  })
}

const deleteAnswerSchema = z.object({ success: z.literal(true) })

export type MetaCopyLevel = "campaign" | "adSet" | "ad"

/** What each level's `/copies` edge answers with: the id of the copy (Ad Campaign Group, Ad Campaign and Ad `copies` references). */
const COPY_ID_FIELDS = {
  campaign: "copied_campaign_id",
  adSet: "copied_adset_id",
  ad: "copied_ad_id",
} as const satisfies Record<MetaCopyLevel, string>

/**
 * The copy always starts PAUSED (`status_option`, also Meta's default), so a
 * copy never starts spending on its own; the name gets this suffix (Meta's own
 * default is a localised "- Copy" of the ad account's locale).
 */
export const META_COPY_STATUS_OPTION = "PAUSED"
export const META_COPY_NAME_SUFFIX = " - Copy"

/**
 * `POST /<id>/copies` of a campaign, ad set or ad: always `PAUSED`, the copy's
 * own name gets `META_COPY_NAME_SUFFIX` (`ONLY_TOP_LEVEL_RENAME`: children keep
 * their names). `deepCopy` copies the children too and exists on campaigns and
 * ad sets only; Meta limits a synchronous deep copy to 3 child ads (51 when
 * asynchronous, which this does not use), see
 * https://developers.facebook.com/docs/marketing-api/reference/ad-campaign-group/copies/
 * and https://developers.facebook.com/docs/marketing-api/reference/ad-campaign/copies/.
 * A create-type call: NEVER retry it. `copiedId` is null when Meta answered
 * without an id we can read.
 */
export function copyObject(input: {
  accessToken: string
  objectId: string
  level: MetaCopyLevel
  deepCopy: boolean
}): Promise<{ copiedId: string | null }> {
  const { accessToken, objectId, level, deepCopy } = input
  const endpoint = `${DEFAULT_API_VERSION}/${objectId}/copies`

  return rescue(endpoint, async () => {
    try {
      const answer = await facebookAdsGraphClient.postJsonFields<
        Record<string, unknown>
      >(endpoint, {
        access_token: accessToken,
        status_option: META_COPY_STATUS_OPTION,
        rename_options: {
          rename_strategy: "ONLY_TOP_LEVEL_RENAME",
          rename_suffix: META_COPY_NAME_SUFFIX,
        },
        ...(level === "ad" ? {} : { deep_copy: deepCopy }),
      })
      const copiedId = answer?.[COPY_ID_FIELDS[level]]
      return {
        copiedId:
          typeof copiedId === "string" && copiedId.trim() !== ""
            ? copiedId
            : null,
      }
    } catch (error) {
      // A success status whose body cannot be read: a copy may exist, so this is not a refusal.
      if (error instanceof SyntaxError) {
        return { copiedId: null }
      }
      throw error
    }
  })
}
