import {
  aiPlatformAgentProviders,
  aiPlatformRouterProviders,
  platformAiPolicyRowsSchema,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const aiPlatformAgentProviderArgSchema = aiPlatformAgentProviders
export const aiPlatformRouterProviderArgSchema = aiPlatformRouterProviders

/** Admin form for one platform AI key. The key is write-only. */
export const aiPlatformSettingsFormSchema = z.object({
  apiKey: z.string().trim().optional(),
  enabled: z.boolean(),
  /** The key's whole model policy, saved with the key in one request. */
  rows: platformAiPolicyRowsSchema,
})
export type AiPlatformSettingsForm = z.infer<
  typeof aiPlatformSettingsFormSchema
>
