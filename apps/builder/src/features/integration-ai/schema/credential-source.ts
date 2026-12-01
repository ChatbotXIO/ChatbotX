import { z } from "zod"

export const aiConnectCredentialSources = z.enum(["own", "platform"])
export type AiConnectCredentialSource = z.infer<
  typeof aiConnectCredentialSources
>

/**
 * Adds the key-source choice to an AI provider's Connect schema: `own`
 * (default) requires `apiKey`; `platform` requires the workspace's
 * confirmation (`acceptedPlatformKey`) instead and sends no key. Model and token fields stay as the
 * provider's own schema defines them, exactly as for an own key.
 */
export function withCredentialSource<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>,
) {
  return schema
    .extend({
      credentialSource: aiConnectCredentialSources.default("own"),
      apiKey: z.string().trim().optional(),
      acceptedPlatformKey: z.boolean().optional(),
    })
    .superRefine((value: object, ctx) => refineCredentialSource(value, ctx))
}

type CredentialSourceValue = {
  credentialSource?: AiConnectCredentialSource
  apiKey?: string
  acceptedPlatformKey?: boolean
}

const refineCredentialSource = (value: object, ctx: z.RefinementCtx) => {
  const { credentialSource, apiKey, acceptedPlatformKey } =
    value as CredentialSourceValue
  if (credentialSource === "own" && !apiKey) {
    ctx.addIssue({ code: "custom", path: ["apiKey"], message: "Required" })
  }
  if (credentialSource === "platform" && acceptedPlatformKey !== true) {
    ctx.addIssue({
      code: "custom",
      path: ["acceptedPlatformKey"],
      message: "Required",
    })
  }
}
