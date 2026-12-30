import type { Oauth2AuthValue } from "@chatbotx.io/sdk"
import { z } from "zod"

export type LeadConnectorConfig = {
  clientId: string
  clientSecret: string
}

export type LeadConnectorAuthValue = Oauth2AuthValue & {
  metadata: {
    scope: string
    locationId: string
    companyId?: string
    locationName?: string
  }
}

const nonEmptyStringSchema = z.string().trim().min(1)

export const leadConnectorTokenSchema = z.object({
  access_token: nonEmptyStringSchema,
  refresh_token: nonEmptyStringSchema,
  expires_in: z.number().positive(),
  scope: z.string().optional(),
})
export type LeadConnectorToken = z.infer<typeof leadConnectorTokenSchema>

export const leadConnectorGrantSchema = leadConnectorTokenSchema.extend({
  userType: z.enum(["Company", "Location"]),
  companyId: nonEmptyStringSchema.optional(),
  locationId: nonEmptyStringSchema.optional(),
})
export type LeadConnectorGrant = z.infer<typeof leadConnectorGrantSchema>

export const installedLocationsSchema = z.object({
  items: z.array(
    z.object({
      _id: nonEmptyStringSchema,
      installedAt: z.string().optional(),
      isInstalled: z.boolean().optional(),
    }),
  ),
  pagination: z.object({
    hasNextPage: z.boolean(),
    nextPageToken: z.string().optional(),
  }),
})

export const locationSchema = z.object({
  location: z.object({ name: z.string().trim().optional() }),
})

export const oauthErrorSchema = z.object({
  error: z.string().optional(),
  error_description: z.string().optional(),
})
