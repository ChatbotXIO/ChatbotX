import type { PostLength } from "@chatbotx.io/utils/post-format"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import type { IdeaClaimFacts } from "@chatbotx.io/utils/post-idea-claims"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import {
  type Occasion,
  upcomingOccasions,
} from "@chatbotx.io/utils/post-occasions"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { workspaceOccasionService } from "../workspace-occasion/service"
import { collectStudioSources } from "./page-sources"
import { PostAiProviderFailure } from "./service"
import { findStudioProduct } from "./studio-product"
import {
  claimFactsOf,
  needsIdeaDescription,
  OCCASION_WINDOW_DAYS,
  type Scope,
  type StudioDraft,
  type StudioModelOps,
  type StudioProfile,
  type StudioSources,
  studioProfileOf,
} from "./studio-shared"

/** What the AI picks a topic from when the seller gave none. */
export type IdeaChainInputs = {
  claimFacts: IdeaClaimFacts
  occasions: Occasion[]
  profile: StudioProfile
  sources: StudioSources
}

/**
 * The page's material for the AI to choose a topic from (no model call), or
 * `null` when there is too little (`needsBusinessDescription`).
 */
export async function loadIdeaChainInputs(
  props: Scope & { country: string | null; now?: Date; timezone: string },
): Promise<IdeaChainInputs | null> {
  const [profile, sources, ownDates] = await Promise.all([
    studioProfileOf(props),
    collectStudioSources(props),
    workspaceOccasionService.list(props.workspaceId),
  ])
  if (needsIdeaDescription(profile, sources)) {
    return null
  }
  return {
    claimFacts: claimFactsOf(sources),
    occasions: upcomingOccasions({
      country: props.country,
      days: OCCASION_WINDOW_DAYS,
      from: props.now ?? new Date(),
      ownDates,
      timezone: props.timezone,
    }),
    profile,
    sources,
  }
}

/**
 * The one way the AI chooses a topic itself (the guided "choose for me" and a
 * draft asked for without a sentence): five ideas from the page's material,
 * the first that needs nothing from the seller, its first opening, then one
 * version per network. Runs inside a guarded call; an empty answer throws
 * `PostAiProviderFailure("emptyOutput")`.
 */
export async function draftChosenIdea(props: {
  /** `short` or `long`; omitted: each network's usual length. */
  format?: PostLength
  inputs: IdeaChainInputs
  language: PostLanguage | null
  ops: Pick<
    StudioModelOps,
    "draftFromIdea" | "suggestIdeas" | "suggestOpenings"
  >
  providerLimits: { limit: number; provider: SocialProvider }[]
  providers: SocialProvider[]
  signal: AbortSignal
  workspaceId: string
}): Promise<{
  draft: StudioDraft
  found: Awaited<ReturnType<typeof findStudioProduct>>
  idea: PostIdea
  opening: string
}> {
  const { inputs, language, ops, signal } = props
  const ideas = await ops.suggestIdeas({
    claimFacts: inputs.claimFacts,
    excludeTitles: [],
    language,
    occasions: inputs.occasions,
    profile: inputs.profile,
    signal,
    sources: inputs.sources,
  })
  // The ops promise at least one idea and one opening; an empty answer is a failed call.
  const idea = ideas.find((item) => item.needsInput === null) ?? ideas[0]
  const found = idea?.productId
    ? await findStudioProduct(props.workspaceId, idea.productId)
    : null
  const [opening] = idea
    ? await ops.suggestOpenings({
        idea,
        language,
        product: found?.product,
        profile: inputs.profile,
        signal,
      })
    : []
  if (!(idea && opening)) {
    throw new PostAiProviderFailure("emptyOutput")
  }
  const draft = await ops.draftFromIdea({
    format: props.format,
    idea,
    language,
    opening,
    product: found?.product,
    profile: inputs.profile,
    providerLimits: props.providerLimits,
    providers: props.providers,
    signal,
  })
  return { draft, found, idea, opening }
}
