import { aiPlatformUnavailableReasons } from "@chatbotx.io/business/ai-platform-credential"
import {
  aiPlatformAgentProviders,
  platformAiAvailableModelSchema,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const aiProviderPathParam = z.enum([
  "claude",
  "deepseek",
  "gemini",
  "muse",
  "openai",
  "openrouter",
])
export type AiProviderPathParam = z.infer<typeof aiProviderPathParam>

export const getAiProviderRequest = z.object({
  provider: aiProviderPathParam.describe("AI provider identifier."),
})

export const aiCredentialSources = z.enum(["own", "platform"])
export type AiCredentialSource = z.infer<typeof aiCredentialSources>

export const updateAiProviderRequest = getAiProviderRequest
  .extend({
    autoReply: z
      .boolean()
      .optional()
      .describe(
        "AI Reply switch. When true, the provider answers inbound messages automatically. Omit to leave it unchanged.",
      ),
    credentialSource: aiCredentialSources
      .optional()
      .describe(
        "Where the API key comes from: `own` (send `apiKey`) or `platform` (the platform's shared key; send `acceptedPlatformKey: true`). Omit to leave the key unchanged.",
      ),
    apiKey: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Your own provider API key. Required with `credentialSource: own`.",
      ),
    acceptedPlatformKey: z
      .boolean()
      .optional()
      .describe(
        "Must be `true` with `credentialSource: platform`: confirms the workspace's content is sent to the provider using the platform's shared key (see `integrations.listAiPlatformProviders`).",
      ),
  })
  .superRefine((value, ctx) => {
    if (value.credentialSource === "own" && !value.apiKey) {
      ctx.addIssue({
        code: "custom",
        path: ["apiKey"],
        message: "apiKey is required when credentialSource is own",
      })
    }
    if (
      value.credentialSource === "platform" &&
      value.acceptedPlatformKey !== true
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["acceptedPlatformKey"],
        message:
          "acceptedPlatformKey must be true when credentialSource is platform",
      })
    }
  })

// Never includes `auth` — the encrypted/secret credential. Only `hasApiKey`
// (a boolean) signals whether a key is configured; the raw secret must never
// reach a public API response.
export const publicAiProviderResource = z.object({
  id: z.string(),
  model: z.string(),
  temperature: z.number().nullable(),
  maxOutputTokens: z.number(),
  autoReply: z.boolean(),
  credentialSource: aiCredentialSources.describe(
    "`own`: the workspace's own API key. `platform`: the platform's shared key.",
  ),
  hasApiKey: z
    .boolean()
    .describe("True only when the workspace stored its own API key."),
})

export const publicAiPlatformProviderSchema = z.object({
  provider: aiPlatformAgentProviders,
  available: z.boolean(),
  reason: aiPlatformUnavailableReasons
    .optional()
    .describe(
      "Why the platform key cannot be used now: notConfigured, disabled, workspaceDeleting or credentialUnreadable.",
    ),
  models: z
    .array(platformAiAvailableModelSchema)
    .describe(
      "Models this workspace may use with `credentialSource: platform`, each with its capability and per-call deduction. Empty when the key is unavailable or no model is enabled; a model not listed is refused. Does not apply to an own key.",
    ),
  usesPlatformKey: z
    .boolean()
    .describe(
      "True when this workspace's integration of the provider currently uses the platform key, so only `models` can run.",
    ),
})
export type PublicAiPlatformProvider = z.infer<
  typeof publicAiPlatformProviderSchema
>

export const listAiPlatformProvidersResponse = z.object({
  data: z.array(publicAiPlatformProviderSchema),
})

export const connectAiProviderRequest = z.object({
  apiKey: z.string().min(1).describe("Provider API key."),
  model: z
    .string()
    .min(1)
    .describe("Model identifier to use for this provider."),
  temperature: z.coerce
    .number()
    .min(0)
    .max(2)
    .describe("Sampling temperature."),
  maxOutputTokens: z.coerce
    .number()
    .int()
    .min(1)
    .max(8192)
    .describe("Maximum tokens generated per response."),
})
