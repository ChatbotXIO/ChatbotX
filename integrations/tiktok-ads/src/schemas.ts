import { z } from "zod"

export const tiktokAdsAuthSchema = z.object({
  accessToken: z.string().trim().min(1),
})
/** The long-term access token. It does not expire (v1.3). */
export type TiktokAdsAuthValue = z.infer<typeof tiktokAdsAuthSchema>

export type TiktokAdsAppCredential = { appId: string; secret: string }

/** The answer envelope: `code` 0 is success, also on HTTP 200 (a failure has code != 0). */
export const tiktokAdsEnvelopeSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
  request_id: z.string().optional(),
  data: z.unknown().optional(),
})

export const accessTokenDataSchema = z.object({
  access_token: z.string().min(1),
  advertiser_ids: z.array(z.string()).optional(),
  // Numeric permission ids; their mapping is not interpreted in R2.
  scope: z.array(z.number()).optional(),
})
export type TiktokAdsTokenGrant = {
  auth: TiktokAdsAuthValue
  scopes: number[]
  /** The advertiser ids the token response carried (names need `listAdvertisers`). */
  advertiserIds: string[]
}

export const advertiserListDataSchema = z.object({
  list: z.array(
    z.object({
      advertiser_id: z.string(),
      advertiser_name: z.string().optional(),
    }),
  ),
})
