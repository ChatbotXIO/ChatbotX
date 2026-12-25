import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  isAiIntegrationId,
  modelConfigFromChoice,
} from "@chatbotx.io/business/post-ai-model-choice"
import { resolvePostAiModel } from "@chatbotx.io/business/social-post-ai/ai-choice"
import { socialPostAiService } from "@chatbotx.io/business/social-post-ai/service"
import { shortestLimit } from "@chatbotx.io/business/social-post-ai/text-limits"
import type {
  FeedAiModelChecker,
  FeedPostWriter,
} from "@chatbotx.io/business/social-post-feed/writer"
import { briefOf } from "./feed-post-brief"
import { asProviderFailure } from "./post-studio/shared"
import type { PostWriterRequest } from "./post-writer"
import { generatePostText } from "./post-writer"
import {
  resolveTranslationModel,
  TranslationIntegrationUnavailableError,
} from "./translation-model"

/** The provider call aborts after this; a slow model never holds a feed check. */
const PROVIDER_TIMEOUT_MS = 20_000

/**
 * Whether `integrationId` + `model` name a usable integration of THIS
 * workspace (the same resolution the composer's "Write with AI" runs before
 * anything is paid for). False for a foreign, disabled or malformed id; any
 * other failure (database, network) is thrown, not reported as "not found".
 */
export const isFeedAiModelUsable: FeedAiModelChecker = async (input) => {
  if (!isAiIntegrationId(input.integrationId)) {
    return false
  }
  try {
    if (input.integrationId === "aiPlatform") {
      await resolvePostAiModel(input)
      return true
    }
    await resolveTranslationModel({
      feature: "feedPostWriter",
      modelConfig: modelConfigFromChoice(input),
      workspaceId: input.workspaceId,
    })
    return true
  } catch (error) {
    if (
      error instanceof TranslationIntegrationUnavailableError ||
      error instanceof ChatbotXException
    ) {
      return false
    }
    throw error
  }
}

/**
 * The text of a feed item's post, written by the model the feed picked (or the
 * workspace Posts writing choice) through the same guarded path as the
 * composer's "Write with AI": the workspace's AI rate limits apply, a repeat
 * of the same item is replayed instead of paid twice, and the answer is cut to
 * the shortest limit of the feed's networks. One shared text for every
 * network, or, with `provider`, one text in that network's style and limit.
 * Throws when it cannot write; the caller falls back to the text template.
 */
export const writeFeedPost: FeedPostWriter = async (input) => {
  const targets = await socialPostAiService.textTargetsForDestinations({
    destinationIds: [...new Set(input.destinationIds)].sort(),
    workspaceId: input.workspaceId,
  })
  const { provider } = input
  const providers = provider ? [provider] : targets.providers
  const limits = provider
    ? targets.limits.filter((item) => item.provider === provider)
    : targets.limits
  const brief = briefOf(input)
  const request: PostWriterRequest = {
    brief,
    callToAction: false,
    callToActionText: null,
    emoji: true,
    hashtags: false,
    languageName: null,
    limit: shortestLimit(limits),
    mode: "write",
    ownerInstructions: input.instructions,
    perNetwork: false,
    providerLimits: limits,
    providers,
    text: null,
    tone: null,
    variants: 1,
  }
  const resolveModel = async () =>
    await resolveTranslationModel({
      feature: "feedPostWriter",
      modelConfig: await resolvePostAiModel({
        integrationId: input.integrationId ?? undefined,
        model: input.model ?? undefined,
        workspaceId: input.workspaceId,
      }),
      workspaceId: input.workspaceId,
    })
  const result = await socialPostAiService.generate({
    actorId: `feed-${input.actorId}`,
    idempotencyKey: input.idempotencyKey,
    inputChars: brief.length,
    limits,
    prepare: resolveModel,
    produce: (resolved) =>
      asProviderFailure(() =>
        generatePostText({
          model: resolved.model,
          request,
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        }),
      ),
    request: {
      ...request,
      destinationIds: input.destinationIds,
      ...(provider ? { provider } : {}),
    },
    workspaceId: input.workspaceId,
  })
  return result.text
}
