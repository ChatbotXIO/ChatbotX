import { modelFailureFacts } from "@chatbotx.io/ai"
import {
  answerAssistant,
  asProviderFailure,
  canResearch,
  draftFromIdea,
  fitVariant,
  generatePost,
  reportingPaidCalls,
  researchTopic,
  suggestCarousel,
  suggestIdeas,
  suggestOpenings,
  suggestPlan,
  writeStoryboard,
  writeVideoPrompt,
} from "@chatbotx.io/ai/post-studio"
import {
  resolveTranslationModel,
  TranslationIntegrationUnavailableError,
} from "@chatbotx.io/ai/translation"
import {
  callKey,
  PostAiProviderFailure,
  resolveDestinations,
  resolvePostAiModel,
  resolvePostAiSearchModel,
  type StudioPostOps,
  type StudioRun,
  socialPostAssistantService,
  socialPostDraftService,
  socialPostResearchService,
  socialPostStudioService,
} from "@chatbotx.io/business"
import type { AIAgentModelConfig } from "@chatbotx.io/database/partials"
import { getChildLogger, toLogSafeError } from "@chatbotx.io/logger"
import { postAiLimits } from "@chatbotx.io/utils/post-ai-limits"
import type { z } from "zod"
import { assertWorkspaceNotBlocked } from "@/lib/workspace-quota"
import type {
  assistantFields,
  autoDraftFields,
  createDraftPostFields,
  draftFromIdeaFields,
  researchFields,
  reviewDraftFields,
  suggestCarouselFields,
  suggestIdeasFields,
  suggestOpeningsFields,
  suggestTimesFields,
  writeVideoPromptFields,
} from "../schema"
import { failureException } from "./generate-post-text"

const logger = getChildLogger("social-posts-ai")

export type Caller = {
  /** Fires when the client closed the request (the seller pressed Stop). */
  signal?: AbortSignal
  /** One in-flight guard per credential: the member id, or the API token id. */
  actorId: string
  /** Who is asking, for the repeat check: `user:<id>` or `token:<id>`. */
  caller: string
  workspace: {
    id: string
    ownerId: string
    targetCountry: string | null
    timezone: string
  }
}

type ModelChoice = {
  idempotencyKey?: string
  integrationId?: string
  model?: string
}

/** The AI the calls are bound to, as the caller is told (`aiUsed`). */
const usedOf = (config: AIAgentModelConfig): StudioPostOps["used"] => ({
  model: config.model,
  provider: "kind" in config ? config.kind : config.provider,
})

const opsFor = (
  model: Parameters<typeof suggestIdeas>[0]["model"],
  used: StudioPostOps["used"],
): StudioPostOps => ({
  assistant: (input) =>
    asProviderFailure(() => answerAssistant({ ...input, model })),
  canResearch: canResearch(used.provider),
  draftFromIdea: (input) =>
    asProviderFailure(() => draftFromIdea({ ...input, model })),
  fitVariant: (input) =>
    asProviderFailure(() => fitVariant({ ...input, model })),
  generatePost: (input) =>
    asProviderFailure(() => generatePost({ ...input, model })),
  research: (input) =>
    asProviderFailure(() =>
      researchTopic({ ...input, model, provider: used.provider }),
    ),
  writeVideoPrompt: (input) =>
    asProviderFailure(() => writeVideoPrompt({ ...input, model })),
  suggestCarousel: (input) =>
    asProviderFailure(() => suggestCarousel({ ...input, model })),
  suggestIdeas: (input) =>
    asProviderFailure(() => suggestIdeas({ ...input, model })),
  suggestOpenings: (input) =>
    asProviderFailure(() => suggestOpenings({ ...input, model })),
  suggestPlan: (input) =>
    asProviderFailure(() => suggestPlan({ ...input, model })),
  used,
  writeStoryboard: (input) =>
    asProviderFailure(() =>
      writeStoryboard({
        ...input,
        maxScenes: postAiLimits().maxScenes,
        model,
      }),
    ),
})

/** Loads the model before anything is paid for (the integration must be this workspace's, enabled and usable). */
const prepareOps = async (
  request: ModelChoice,
  workspaceId: string,
  paid: () => void,
  resolveModel = resolvePostAiModel,
): Promise<StudioPostOps> => {
  const modelConfig = await resolveModel({
    integrationId: request.integrationId,
    model: request.model,
    workspaceId,
  })
  try {
    const resolved = await resolveTranslationModel({
      modelConfig,
      workspaceId,
      feature: "postStudio",
    })
    return opsFor(reportingPaidCalls(resolved.model, paid), usedOf(modelConfig))
  } catch (error) {
    if (error instanceof TranslationIntegrationUnavailableError) {
      throw failureException("integrationUnavailable")
    }
    throw error
  }
}

/**
 * The guard's inputs for one procedure. The key is derived by `callKey`: the
 * caller's own `idempotencyKey` when sent, else the request itself, so an
 * identical call within the replay window returns the earlier result with no
 * second paid call. `resolved` is what the server filled in for what the
 * caller left out (the destinations), so a default that changed between two
 * calls is a new call and not a reused key.
 */
export const runFor = async (props: {
  ctx: Caller
  procedure: string
  request: ModelChoice
  resolved: unknown
  /** Which AI does it; default: the one that writes. */
  resolveModel?: typeof resolvePostAiModel
}): Promise<StudioRun<StudioPostOps>> => {
  const { idempotencyKey, ...decisive } = props.request
  return {
    actorId: props.ctx.actorId,
    choice: props.request.integrationId
      ? {
          integrationId: props.request.integrationId,
          model: props.request.model,
        }
      : null,
    idempotencyKey: await callKey({
      caller: props.ctx.caller,
      idempotencyKey,
      procedure: props.procedure,
      request: { ...decisive, resolved: props.resolved },
    }),
    prepare: (context) =>
      prepareOps(
        props.request,
        props.ctx.workspace.id,
        context.paid,
        props.resolveModel,
      ),
    requestSignal: props.ctx.signal,
  }
}

/**
 * A call that spends the workspace's AI key: refused in an expired workspace
 * (invariant 14), and a provider failure becomes the API's own error.
 */
export const spendingCall = async <T>(
  ctx: Caller,
  procedure: string,
  call: () => Promise<T>,
): Promise<T> => {
  await assertWorkspaceNotBlocked(ctx.workspace.ownerId)
  try {
    return await call()
  } catch (error) {
    if (error instanceof PostAiProviderFailure) {
      logger.warn(
        {
          action: procedure,
          err: toLogSafeError(error.cause ?? error),
          ...modelFailureFacts(error.cause),
          reason: error.code,
          workspaceId: ctx.workspace.id,
        },
        "[social-posts-ai] studio call failed",
      )
      throw failureException(error.code)
    }
    throw error
  }
}

/** The one destination a profile is read from: the one named, else the first ready. */
const profileDestination = async (
  workspaceId: string,
  destination: string | undefined,
): Promise<string> => {
  const [first] = await resolveDestinations({
    destinations: destination ? [destination] : undefined,
    workspaceId,
  })
  return first
}

export async function suggestIdeasFor(
  ctx: Caller,
  request: z.output<typeof suggestIdeasFields>,
) {
  return await spendingCall(ctx, "suggestIdeas", async () => {
    const publishDestinationId = await profileDestination(
      ctx.workspace.id,
      request.destination,
    )
    const result = await socialPostStudioService.suggestIdeas({
      country: ctx.workspace.targetCountry,
      timezone: ctx.workspace.timezone,
      excludeTitles: request.excludeTitles,
      from: request.from,
      language: request.language,
      publishDestinationId,
      run: await runFor({
        ctx,
        procedure: "suggestIdeas",
        request,
        resolved: publishDestinationId,
      }),
      workspaceId: ctx.workspace.id,
    })
    return "ideas" in result
      ? { ...result, needsBusinessDescription: false }
      : { ideas: [], needsBusinessDescription: true }
  })
}

export async function suggestOpeningsFor(
  ctx: Caller,
  request: z.output<typeof suggestOpeningsFields>,
) {
  return await spendingCall(ctx, "suggestOpenings", async () => {
    const publishDestinationId = await profileDestination(
      ctx.workspace.id,
      request.destination,
    )
    return await socialPostStudioService.suggestOpenings({
      // The request schema lets exactly one of them through.
      ...(request.idea
        ? { idea: request.idea }
        : { prompt: request.prompt ?? "" }),
      language: request.language,
      previous: request.previous,
      publishDestinationId,
      run: await runFor({
        ctx,
        procedure: "suggestOpenings",
        request,
        resolved: publishDestinationId,
      }),
      workspaceId: ctx.workspace.id,
    })
  })
}

/**
 * Web findings about a topic, only on request (one paid call through the
 * workspace AI's own web search). Kept 24 hours for `createDraftPost`.
 */
export async function researchFor(
  ctx: Caller,
  request: z.output<typeof researchFields>,
) {
  return await spendingCall(ctx, "research", async () => {
    const publishDestinationId = await profileDestination(
      ctx.workspace.id,
      request.destination,
    )
    return await socialPostResearchService.research({
      language: request.language,
      publishDestinationId,
      query: request.query,
      run: await runFor({
        ctx,
        procedure: "research",
        request,
        resolveModel: resolvePostAiSearchModel,
        resolved: publishDestinationId,
      }),
      workspaceId: ctx.workspace.id,
    })
  })
}

/**
 * One answer of the posts assistant to the visible conversation. It may save
 * drafts; scheduling or editing come back as proposals the seller applies.
 */
export async function assistantFor(
  ctx: Caller & {
    author: { createdById: string | null; createdVia: "api" | "ui" }
  },
  request: z.output<typeof assistantFields>,
) {
  return await spendingCall(ctx, "assistant", async () =>
    socialPostAssistantService.reply({
      author: ctx.author,
      messages: request.messages,
      run: await runFor({
        ctx,
        procedure: "assistant",
        request,
        resolved: null,
      }),
      workspaceId: ctx.workspace.id,
    }),
  )
}

export async function suggestCarouselFor(
  ctx: Caller,
  request: z.output<typeof suggestCarouselFields>,
) {
  return await spendingCall(ctx, "suggestCarousel", async () => {
    const publishDestinationId = await profileDestination(
      ctx.workspace.id,
      request.destination,
    )
    return await socialPostStudioService.suggestCarousel({
      kind: request.kind,
      language: request.language,
      photoCount: request.photoCount,
      postText: request.text,
      publishDestinationId,
      run: await runFor({
        ctx,
        procedure: "suggestCarousel",
        request,
        resolved: publishDestinationId,
      }),
      workspaceId: ctx.workspace.id,
    })
  })
}

export async function writeVideoPromptFor(
  ctx: Caller,
  request: z.output<typeof writeVideoPromptFields>,
) {
  return await spendingCall(ctx, "writeVideoPrompt", async () => {
    const publishDestinationId = await profileDestination(
      ctx.workspace.id,
      request.destination,
    )
    return await socialPostStudioService.writeVideoPrompt({
      aspect: request.aspect,
      hasStartImage: request.hasStartImage,
      language: request.language,
      postText: request.text,
      publishDestinationId,
      run: await runFor({
        ctx,
        procedure: "writeVideoPrompt",
        request,
        resolved: publishDestinationId,
      }),
      workspaceId: ctx.workspace.id,
    })
  })
}

export async function draftFromIdeaFor(
  ctx: Caller,
  request: z.output<typeof draftFromIdeaFields>,
) {
  return await spendingCall(ctx, "draftFromIdea", async () => {
    const destinationIds = await resolveDestinations({
      destinations: request.destinations,
      workspaceId: ctx.workspace.id,
    })
    return await socialPostStudioService.draftFromIdea({
      destinationIds,
      format: request.format,
      idea: request.idea,
      language: request.language,
      opening: request.opening,
      previous: request.previous,
      publishDestinationId: destinationIds[0],
      run: await runFor({
        ctx,
        procedure: "draftFromIdea",
        request,
        resolved: destinationIds,
      }),
      workspaceId: ctx.workspace.id,
    })
  })
}

export async function autoDraftFor(
  ctx: Caller,
  request: z.output<typeof autoDraftFields>,
) {
  return await spendingCall(ctx, "autoDraft", async () => {
    const destinationIds = await resolveDestinations({
      destinations: request.destinations,
      workspaceId: ctx.workspace.id,
    })
    const result = await socialPostStudioService.autoDraft({
      country: ctx.workspace.targetCountry,
      timezone: ctx.workspace.timezone,
      destinationIds,
      format: request.format,
      language: request.language,
      publishDestinationId: destinationIds[0],
      run: await runFor({
        ctx,
        procedure: "autoDraft",
        request,
        resolved: destinationIds,
      }),
      workspaceId: ctx.workspace.id,
    })
    return "needsBusinessDescription" in result
      ? {
          idea: null,
          media: [],
          missingFacts: [],
          needsBusinessDescription: true,
          opening: null,
          time: null,
          variants: [],
        }
      : { ...result, needsBusinessDescription: false }
  })
}

/** Times come from the workspace's own data: no model, no cost, allowed in an expired workspace. */
export async function suggestTimesFor(
  workspace: Caller["workspace"],
  request: z.output<typeof suggestTimesFields>,
) {
  return await socialPostStudioService.suggestTimes({
    publishDestinationId: await profileDestination(
      workspace.id,
      request.destination,
    ),
    workspaceId: workspace.id,
  })
}

/** The check reads rules and the workspace's own destinations: no model, no cost. */
export async function reviewDraftFor(
  workspace: Caller["workspace"],
  request: z.output<typeof reviewDraftFields>,
) {
  return await socialPostStudioService.reviewDraft({
    ...request,
    workspaceId: workspace.id,
  })
}

/**
 * One sentence (or none) to a saved draft. Like every spending call it is
 * refused in an expired workspace; the draft is made inside the guarded call
 * (see `socialPostDraftService.create`), so a repeat or a double click never
 * makes a second post.
 */
export async function createDraftPostFor(
  ctx: Caller & {
    author: { createdById: string | null; createdVia: "api" | "ui" }
  },
  request: z.output<typeof createDraftPostFields>,
) {
  return await spendingCall(ctx, "createDraftPost", async () =>
    socialPostDraftService.create({
      author: ctx.author,
      callerSentKey: Boolean(request.idempotencyKey),
      caller: ctx.caller,
      country: ctx.workspace.targetCountry,
      // Resolved by the service after the caller's key is looked up.
      destinations: request.destinations,
      language: request.language,
      format: request.format,
      media: request.media,
      opening: request.opening,
      research: request.researchId
        ? { researchId: request.researchId, sourceIds: request.sourceIds }
        : undefined,
      prompt: request.prompt ?? null,
      run: await runFor({
        ctx,
        procedure: "createDraftPost",
        request,
        // The service adds the resolved destinations to a derived key.
        resolved: null,
      }),
      signatureId: request.signatureId,
      threadPieces: request.threadPieces,
      when: request.when,
      workspaceId: ctx.workspace.id,
    }),
  )
}
