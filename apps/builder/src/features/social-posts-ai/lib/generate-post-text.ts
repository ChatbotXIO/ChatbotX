import { modelFailureFacts } from "@chatbotx.io/ai"
import { asProviderFailure } from "@chatbotx.io/ai/post-studio"
import {
  generatePostText as callWriter,
  POST_WRITER_FIRST_COMMENT_MAX_CHARS,
  type PostWriterRequest,
} from "@chatbotx.io/ai/post-writer"
import {
  resolveTranslationModel,
  TranslationIntegrationUnavailableError,
} from "@chatbotx.io/ai/translation"
import {
  languagePromptName,
  normalizeLanguageCode,
  type PostAiFailureCode,
  PostAiProviderFailure,
  type PostAiResult,
  pageWritingContextOf,
  resolvePostAiModel,
  shortestLimit,
  socialPostAiService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { postTextLimitsFor } from "@chatbotx.io/business/social-post-ai/text-limits"
import { getChildLogger, toLogSafeError } from "@chatbotx.io/logger"
import { socialProviders } from "@chatbotx.io/utils/social-account"
import type { z } from "zod"
import { assertWorkspaceNotBlocked } from "@/lib/workspace-quota"
import type { generatePostTextRequest } from "../schema"
import { defaultWritingToggles, uniqueProviders } from "./writing-defaults"

const logger = getChildLogger("social-posts-ai")

/** The provider call aborts after this; the service's in-flight claim outlives it. */
const PROVIDER_TIMEOUT_MS = 15_000
type Request = z.output<typeof generatePostTextRequest>

export const failureException = (
  code: PostAiFailureCode,
): ChatbotXException => {
  switch (code) {
    case "timeout":
      return new ChatbotXException(
        "The AI model did not answer in time.",
        "aiTimeout",
        504,
      )
    case "rateLimited":
      return new ChatbotXException(
        "The AI provider is rate limiting requests.",
        "aiRateLimited",
        429,
      )
    case "creditsExhausted":
      return new ChatbotXException(
        "No AI credits left.",
        "aiPlatformCreditsExhausted",
        402,
      )
    case "integrationUnavailable":
      return new ChatbotXException(
        "The AI integration was refused: it is missing or disabled, its key is invalid, or its account has no credit or reached a spend limit. Check it in Integrations.",
        "aiNeedsReconfiguration",
        409,
      )
    case "emptyOutput":
      return new ChatbotXException(
        "The AI model returned no text.",
        "aiEmptyOutput",
        502,
      )
    default:
      return new ChatbotXException(
        "The AI provider failed to write the text.",
        "aiProviderError",
        502,
      )
  }
}

const languageNameOf = (language: string | undefined): string | null => {
  if (!language) {
    return null
  }
  return languagePromptName(normalizeLanguageCode(language) ?? language)
}

/**
 * Loads the model before anything is paid for: `resolvePostAiModel` chooses
 * the AI (the choosing rules live in business), and `resolveTranslationModel`
 * checks that the integration is this workspace's own, enabled and usable.
 */
const resolveModel = async (request: Request, workspaceId: string) => {
  const modelConfig = await resolvePostAiModel({
    integrationId: request.integrationId,
    model: request.model,
    workspaceId,
  })
  try {
    return await resolveTranslationModel({
      modelConfig,
      workspaceId,
      feature: "postWriter",
    })
  } catch (error) {
    if (error instanceof TranslationIntegrationUnavailableError) {
      throw failureException("integrationUnavailable")
    }
    throw error
  }
}

/**
 * Suggests post text. Only returns it: nothing is saved or published. The
 * public API and the composer both call this. Refused in a trial-expired
 * workspace (it spends the workspace's AI key).
 */
export async function generatePostText(props: {
  /** Who is calling (a member id, or the API credential id): the in-flight guard is per actor. */
  actorId: string
  request: Request
  workspace: { id: string; ownerId: string }
}): Promise<PostAiResult> {
  const { request, workspace } = props
  await assertWorkspaceNotBlocked(workspace.ownerId)
  const destinationIds = [...new Set(request.destinationIds ?? [])].sort()
  const targets = await socialPostAiService.textTargetsForDestinations({
    destinationIds,
    workspaceId: workspace.id,
  })
  const providers = uniqueProviders(request.providers ?? targets.providers)
  // The destinations' limits; networks named without a destination (an edit
  // of one page's version) keep their own documented limits.
  const destinationLimits =
    destinationIds.length > 0 ? targets.limits : postTextLimitsFor(providers)
  // A first comment is cut to its own short cap, also for a network that
  // documents no limit and when no network is named.
  const limits =
    request.mode === "firstComment"
      ? (providers.length > 0 ? providers : socialProviders.options).map(
          (provider) => ({
            limit: Math.min(
              destinationLimits.find((item) => item.provider === provider)
                ?.limit ?? POST_WRITER_FIRST_COMMENT_MAX_CHARS,
              POST_WRITER_FIRST_COMMENT_MAX_CHARS,
            ),
            provider,
          }),
        )
      : destinationLimits
  const limit = shortestLimit(limits)
  const defaults = defaultWritingToggles(providers)
  // One page's voice and owner instructions: the first of the sorted ids, so
  // the same destinations in another order are the same (replayable) call.
  // Hashtags take no voice: their prompt leaves the page out.
  const pageId = request.mode === "hashtags" ? undefined : destinationIds[0]
  const writerRequest: Omit<PostWriterRequest, "ownerInstructions" | "page"> = {
    brief: request.brief ?? null,
    callToAction: request.callToAction ?? Boolean(request.callToActionText),
    callToActionText: request.callToActionText ?? null,
    focus: request.focus ?? null,
    instruction: request.instruction ?? null,
    emoji: request.emoji ?? defaults.emoji,
    hashtags: request.hashtags ?? defaults.hashtags,
    languageName: languageNameOf(request.language),
    limit,
    mode: request.mode,
    perNetwork: request.perNetwork ?? false,
    previous: request.previous,
    providerLimits: limits,
    providers,
    text: request.text ?? null,
    tone: request.tone ?? null,
    variants: request.variants ?? 1,
  }
  // What decides the output, with the defaults filled in, so the same key
  // with a request that only spells a default differently is still the same call.
  const { idempotencyKey: _key, ...given } = request
  const decisive = {
    ...given,
    callToAction: writerRequest.callToAction,
    emoji: writerRequest.emoji,
    hashtags: writerRequest.hashtags,
    perNetwork: writerRequest.perNetwork,
    providers,
    variants: writerRequest.variants,
  }
  const startedAt = Date.now()
  try {
    const result = await socialPostAiService.generate({
      actorId: props.actorId,
      idempotencyKey: request.idempotencyKey,
      inputChars:
        (request.text?.length ?? 0) +
        (request.brief?.length ?? 0) +
        (request.instruction?.length ?? 0) +
        (request.callToActionText?.length ?? 0),
      limits,
      // Read only for a call that is made: a replayed answer reads nothing.
      prepare: async () => {
        const [resolved, context] = await Promise.all([
          resolveModel(request, workspace.id),
          pageId
            ? pageWritingContextOf({
                publishDestinationId: pageId,
                workspaceId: workspace.id,
              })
            : { ownerInstructions: null, page: null },
        ])
        return { context, model: resolved.model }
      },
      produce: ({ context, model }) =>
        asProviderFailure(() =>
          callWriter({
            model,
            request: { ...writerRequest, ...context },
            signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
          }),
        ),
      request: { ...decisive, destinationIds },
      workspaceId: workspace.id,
    })
    // Counts only: never the prompt or the answer.
    logger.info(
      {
        action: "generatePostText",
        elapsedMs: Date.now() - startedAt,
        inputChars: result.usage.inputChars,
        mode: request.mode,
        outputChars: result.usage.outputChars,
        truncated: result.truncated,
        workspaceId: workspace.id,
      },
      "[social-posts-ai] text suggested",
    )
    return result
  } catch (error) {
    if (error instanceof PostAiProviderFailure) {
      logger.warn(
        {
          action: "generatePostText",
          err: toLogSafeError(error.cause ?? error),
          ...modelFailureFacts(error.cause),
          mode: request.mode,
          reason: error.code,
          workspaceId: workspace.id,
        },
        "[social-posts-ai] writing failed",
      )
      throw failureException(error.code)
    }
    throw error
  }
}
