import {
  aiProviders,
  claudeModels,
  deepseekModels,
  geminiModels,
  museModels,
  openaiModels,
  openrouterModels,
} from "@chatbotx.io/ai"
import {
  aiAgentActionRulesSchema,
  aiMessageRoles,
} from "@chatbotx.io/database/partials"
import {
  MUSE_MAX_TEMPERATURE,
  MUSE_REASONING_HEADROOM_TOKENS,
} from "@chatbotx.io/flow-config"
import { z } from "zod"
import { MAX_WEB_SEARCH_AUTHORIZED_DOMAINS } from "../lib/web-search-tool"

const webSearchAuthorizedDomainsSchema = z
  .array(
    z.object({
      value: z
        .string()
        .trim()
        .pipe(z.hostname())
        .describe("Bare hostname without scheme or path, e.g. `example.com`."),
    }),
  )
  .max(MAX_WEB_SEARCH_AUTHORIZED_DOMAINS)

const actionPromptSchema = z
  .string()
  .trim()
  .max(10_000)
  .transform((value) => value || null)
  .nullable()

export const createAIAgentRequest = z.object({
  name: z.string().trim().min(1).max(255).describe("AI agent name."),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(10_000)
    .describe("System prompt that defines the agent's behavior."),
  messages: z
    .array(
      z.object({
        role: aiMessageRoles.describe(
          "Who the seed message is attributed to: `user`, `assistant`, `system` or `developer`.",
        ),
        content: z
          .string()
          .trim()
          .min(1)
          .max(255)
          .describe("Seed message text, 1-255 characters."),
      }),
    )
    .describe(
      "Seed conversation history (role/content pairs) shown to the model before user input.",
    ),
  models: z
    .array(
      z.union([
        z.discriminatedUnion("provider", [
          z.object({
            provider: z
              .literal(aiProviders.enum.gemini)
              .describe("AI provider for this model entry."),
            model: geminiModels.describe(
              "Model id offered by the `gemini` provider.",
            ),
          }),
          z.object({
            provider: z
              .literal(aiProviders.enum.openai)
              .describe("AI provider for this model entry."),
            model: openaiModels.describe(
              "Model id offered by the `openai` provider.",
            ),
          }),
          z.object({
            provider: z
              .literal(aiProviders.enum.claude)
              .describe("AI provider for this model entry."),
            model: claudeModels.describe(
              "Model id offered by the `claude` provider.",
            ),
          }),
          z.object({
            provider: z
              .literal(aiProviders.enum.deepseek)
              .describe("AI provider for this model entry."),
            model: deepseekModels.describe(
              "Model id offered by the `deepseek` provider.",
            ),
          }),
          z.object({
            provider: z
              .literal(aiProviders.enum.openrouter)
              .describe("AI provider for this model entry."),
            model: openrouterModels.describe(
              "Model id offered by the `openrouter` provider.",
            ),
          }),
          z.object({
            provider: z
              .literal(aiProviders.enum.muse)
              .describe("AI provider for this model entry."),
            model: museModels.describe(
              "Model id offered by the `muse` provider.",
            ),
          }),
        ]),
        z.object({
          kind: z
            .literal("openaiCompatible")
            .describe(
              "Marks a model served by a connected OpenAI-compatible integration instead of a built-in provider.",
            ),
          integrationId: z
            .string()
            .trim()
            .min(1)
            .describe(
              "Id of the connected OpenAI-compatible integration. Get it from `integrations.list`.",
            ),
          model: z
            .string()
            .trim()
            .min(1)
            .describe("Model name as exposed by that integration's endpoint."),
        }),
        z.object({
          kind: z
            .literal("aiPlatform")
            .describe(
              "Marks a model of the platform's AI (AI Platform), paid with the workspace owner's AI credits. Needs AI Platform turned on for the workspace (`aiPlatform.get`).",
            ),
          model: z
            .string()
            .trim()
            .max(255)
            .describe(
              "AI Platform model id from `aiPlatform.get` → `models`. Empty string = the platform's default model.",
            ),
        }),
      ]),
    )
    .describe(
      "Ordered fallback list of models to try. The first entry is preferred; later ones are used if it fails (an AI Platform entry is skipped when credits run out or AI Platform is off).",
    ),
  temperature: z
    .number()
    .min(0)
    .max(2)
    .describe(
      `Sampling temperature, 0-2. Muse models use at most ${MUSE_MAX_TEMPERATURE}; a higher value is lowered to it.`,
    ),
  maxOutputTokens: z
    .number()
    .min(1)
    .max(32_768)
    .describe(
      `Maximum tokens the model may generate in one reply. For Muse models this is the reply-text budget: up to ${MUSE_REASONING_HEADROOM_TOKENS} extra reasoning tokens may be used on top, billed as output.`,
    ),
  tools: z
    .array(z.string())
    .describe("Tool names this agent is allowed to call."),
  webSearchAuthorizedDomains: webSearchAuthorizedDomainsSchema
    .default([])
    .describe(
      `Domains the agent's web-search tool is restricted to, up to ${MAX_WEB_SEARCH_AUTHORIZED_DOMAINS}. Empty means unrestricted.`,
    ),
  isDefault: z
    .boolean()
    .describe("Whether this is the workspace's default AI agent."),
  isRichResponse: z
    .boolean()
    .default(false)
    .describe(
      "Whether the agent may return rich (card/button) responses instead of plain text.",
    ),
  actionPrompt: actionPromptSchema
    .default(null)
    .describe("Optional private instructions used while matching AI actions."),
  actionRules: aiAgentActionRulesSchema
    .default([])
    .describe("Private AI action rules for inbound direct messages."),
})
export type CreateAIAgentRequest = z.infer<typeof createAIAgentRequest>

export const updateAIAgentRequest = createAIAgentRequest
  .extend({
    webSearchAuthorizedDomains: webSearchAuthorizedDomainsSchema.describe(
      `Domains the agent's web-search tool is restricted to, up to ${MAX_WEB_SEARCH_AUTHORIZED_DOMAINS}. Empty means unrestricted.`,
    ),
    isRichResponse: z
      .boolean()
      .describe(
        "Whether the agent may return rich (card/button) responses instead of plain text.",
      ),
  })
  .partial()
  // Defaults are appropriate for a create, but must not silently erase a
  // configured action prompt or rule list during a partial update.
  .extend({
    actionPrompt: actionPromptSchema.optional(),
    actionRules: aiAgentActionRulesSchema.optional(),
  })
export type UpdateAIAgentRequest = z.infer<typeof updateAIAgentRequest>
