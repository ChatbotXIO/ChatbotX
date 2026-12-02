import {
  aiPlatformUnavailableReasons,
  decisionConnectionSafeSchema,
} from "@chatbotx.io/business"
import {
  aiPlatformRouterProviders,
  platformAiAvailableModelSchema,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import { decisionConnectionActionSchema } from "./action"

/** A credential-safe connection projection for workspace-token callers. */
export const publicDecisionConnectionSchema = decisionConnectionSafeSchema

const publicDecisionConnectionFields = {
  defaultModel: decisionConnectionActionSchema.shape.defaultModel.describe(
    "Default provider model. It must be included in `modelCatalog`, or null to use the first catalog model.",
  ),
  endpoint: decisionConnectionActionSchema.shape.endpoint.describe(
    "Provider endpoint, or null when the provider kind has a built-in endpoint.",
  ),
  modelCatalog: decisionConnectionActionSchema.shape.modelCatalog.describe(
    "Provider model ids available to profiles using this connection.",
  ),
  name: decisionConnectionActionSchema.shape.name.describe(
    "Human-readable connection name.",
  ),
  providerKind: decisionConnectionActionSchema.shape.providerKind.describe(
    "Provider protocol used for the connection.",
  ),
}

export const createPublicDecisionConnectionSchema =
  decisionConnectionActionSchema.extend({
    ...publicDecisionConnectionFields,
    credential: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .optional()
      .describe("Provider API credential. Write-only; it is never returned."),
    credentialSource: decisionConnectionActionSchema.shape.credentialSource
      .describe(
        "Where the provider key comes from: `workspace` with `credential`, or `platform` with `acceptedPlatformKey: true`.",
      )
      .optional(),
    acceptedPlatformKey:
      decisionConnectionActionSchema.shape.acceptedPlatformKey.describe(
        "Must be `true` when selecting `credentialSource: platform`: confirms the workspace's content is sent to the provider using the platform's shared key.",
      ),
  })

export const updatePublicDecisionConnectionSchema =
  decisionConnectionActionSchema.extend({
    ...publicDecisionConnectionFields,
    credential: decisionConnectionActionSchema.shape.credential.describe(
      "Replacement provider API credential. Omit it to keep the existing secret; it is never returned.",
    ),
    credentialSource: decisionConnectionActionSchema.shape.credentialSource
      .describe(
        "Where the provider key comes from. Omit to keep the existing source.",
      )
      .optional(),
    acceptedPlatformKey:
      decisionConnectionActionSchema.shape.acceptedPlatformKey.describe(
        "Must be `true` when switching to `credentialSource: platform`: confirms the workspace's content is sent to the provider using the platform's shared key.",
      ),
  })

export const publicDecisionPlatformProviderSchema = z
  .object({
    provider: aiPlatformRouterProviders,
    available: z.boolean(),
    reason: aiPlatformUnavailableReasons.optional(),
    models: z
      .array(platformAiAvailableModelSchema)
      .describe(
        "TypeSafe model IDs enabled for the platform key (capability `routerEvaluation`), each with its per-call deduction. A platform connection's `modelCatalog` must be a subset; empty when unavailable or none is enabled.",
      ),
    usesPlatformKey: z
      .boolean()
      .describe(
        "Always false here: AI Router chooses the platform key per connection (`credentialSource`).",
      ),
  })
  .strict()

export const publicDecisionConnectionStatusSchema = z
  .object({
    enabled: z.boolean().describe("Whether the connection is usable."),
  })
  .strict()

export const publicDecisionConnectionTestResultSchema = z
  .object({
    code: z.string(),
    latencyMs: z.number().int().nonnegative(),
    model: z.string(),
    status: z.enum(["failed", "passed"]),
  })
  .strict()
