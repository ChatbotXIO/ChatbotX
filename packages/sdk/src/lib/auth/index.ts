import { z } from "zod"

export const AuthType = {
  none: "none",
  basicAuth: "basicAuth",
  oauth2: "oauth2",
  secretText: "secretText",
  custom: "custom",
} as const
export type AuthType = (typeof AuthType)[keyof typeof AuthType]

export const noneAuthSchema = z
  .object({
    authType: z.literal(AuthType.none),
  })
  .passthrough()
export type NoneAuthConfig = z.infer<typeof noneAuthSchema>

export type Oauth2Config = {
  clientId: string
  clientSecret: string
  redirectUrl: string
  version?: string
  verifyToken?: string
  stateParams?: Record<string, unknown>
}

export const oauth2AuthSchema = z
  .object({
    authType: z.literal(AuthType.oauth2),
    clientId: z.string().trim().min(1),
    clientSecret: z.string().trim().min(1),
    redirectUrl: z.string().trim().min(1),
    version: z.string().trim().optional(),
    verifyToken: z.string().trim().optional(),
    tokens: z.object({
      accessToken: z.string().trim().min(1),
      expiresAt: z.string().trim().optional(),
      refreshToken: z.string().trim().nullish(),
      refreshTokenExpiresAt: z.string().trim().nullish(),
    }),
    metadata: z.record(z.string().trim().min(1), z.unknown()).optional(),
  })
  .passthrough()
export type Oauth2AuthValue = z.infer<typeof oauth2AuthSchema>

/**
 * The OAuth2 member of `authValueSchema`: an empty `clientSecret` (an app added
 * from one of its tokens) parses only together with the explicit
 * `noClientSecret` marker, checked on `authValueSchema`. Without the marker an
 * empty secret is still rejected, so no other OAuth2 channel is loosened.
 */
const oauth2StoredAuthSchema = oauth2AuthSchema.extend({
  clientSecret: z.string().trim(),
  noClientSecret: z.literal(true).optional(),
})

export const secretTextAuthSchema = z
  .object({
    authType: z.literal(AuthType.secretText),
    secretText: z.string().trim().min(1),
  })
  .passthrough()
export type SecretTextAuthValue = z.infer<typeof secretTextAuthSchema>

export const customAuthSchema = z
  .object({
    authType: z.literal(AuthType.custom),
  })
  .passthrough()
export type CustomAuthValue = z.infer<typeof customAuthSchema>

export const authValueSchema = z
  .discriminatedUnion("authType", [
    noneAuthSchema,
    oauth2StoredAuthSchema,
    secretTextAuthSchema,
    customAuthSchema,
  ])
  .refine(
    (auth) =>
      auth.authType !== AuthType.oauth2 ||
      auth.clientSecret !== "" ||
      auth.noClientSecret === true,
    { path: ["clientSecret"], message: "clientSecret is required" },
  )
export type AuthValue = z.infer<typeof authValueSchema>
