import type {
  CarouselKind,
  CarouselSuggestion,
  PageProfileData,
} from "@chatbotx.io/database/partials"
import { publishDestinationStateRepository } from "@chatbotx.io/database/repositories"
import type { PostLength } from "@chatbotx.io/utils/post-format"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import {
  computeIdeaClaimFacts,
  type IdeaClaimFacts,
} from "@chatbotx.io/utils/post-idea-claims"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { Occasion } from "@chatbotx.io/utils/post-occasions"
import type { PostPlanSuggestion } from "@chatbotx.io/utils/post-plan"
import type { PostPlanFormat } from "@chatbotx.io/utils/post-plan-format"
import type { PlanSlot } from "@chatbotx.io/utils/posting-slots"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { publishDestinationProfileService } from "./page-profile.service"
import { EMPTY_PAGE_PROFILE_DATA } from "./page-profile-merge"
import { PAGE_PROFILE_MIN_POSTS, type PageSources } from "./page-sources"
import type { GuardedAiRun } from "./service"
import type { StudioProduct } from "./studio-product"

export const OCCASION_WINDOW_DAYS = 30
/** One model call aborts after this (the AI package's own limit). */
const MODEL_CALL_SECONDS = 15
/** Model calls one operation may make: ideas, openings and the draft each retry once. */
export const IDEA_CALLS = 2
export const OPENING_CALLS = 2
export const DRAFT_CALLS = 2
export const deadlineFor = (calls: number): number => calls * MODEL_CALL_SECONDS
/** Model calls of the AI choosing the topic itself: ideas, openings and the draft. */
export const IDEA_CHAIN_CALLS = IDEA_CALLS + OPENING_CALLS + DRAFT_CALLS

/** What openings are written for: an idea the AI suggested, or the seller's own sentence. */
export type OpeningsSubject = { idea: PostIdea } | { prompt: string }

export type StudioProfile = PageProfileData & {
  instructions?: readonly string[]
  /** The page's display name: never stored with the profile, read with it. */
  pageName?: string | null
}
export type { StudioProduct } from "./studio-product"
export type StudioSources = Pick<
  PageSources,
  "comments" | "products" | "recentPosts"
>

export type StudioDraft = {
  /** Names of the facts the post still needs (`[GIÁ]` is `GIÁ`). */
  missingFacts: string[]
  variants: { provider: SocialProvider; text: string }[]
}

/**
 * The model calls, bound to the model the caller resolved. Injected because
 * this package cannot import the AI package (same as `generate`'s `produce`).
 * A call that fails with a provider or output error must throw
 * `PostAiProviderFailure`, so the guard remembers it for a replay.
 */
export type StudioModelOps = {
  draftFromIdea: (input: {
    /** `short` or `long`; omitted: each network's usual length. */
    format?: PostLength
    idea: PostIdea
    opening?: string
    previous?: readonly string[]
    product?: StudioProduct
    language: PostLanguage | null
    profile: StudioProfile
    providerLimits: { limit: number; provider: SocialProvider }[]
    providers: SocialProvider[]
    signal: AbortSignal
  }) => Promise<StudioDraft>
  /** The scenes of a slideshow video from the post text (3 up to the most scenes of `postAiLimits()`, each a short sentence). */
  writeStoryboard: (input: {
    postText: string
    language: PostLanguage | null
    profile: StudioProfile
    signal: AbortSignal
  }) => Promise<{ scenes: { text: string }[] }>
  /** The slides of a carousel from the post text (4 to 8, a headline and an optional body each). */
  suggestCarousel: (input: {
    kind?: CarouselKind
    photoCount: number
    postText: string
    language: PostLanguage | null
    profile: StudioProfile
    signal: AbortSignal
  }) => Promise<CarouselSuggestion>
  /** The shot description a video model films the post from (one short paragraph). */
  writeVideoPrompt: (input: {
    /** The frame shape of the video (`9:16`...); omitted: not told to the model. */
    aspect?: string
    hasStartImage: boolean
    postText: string
    language: PostLanguage | null
    profile: StudioProfile
    signal: AbortSignal
  }) => Promise<{ prompt: string }>
  suggestIdeas: (input: {
    claimFacts: IdeaClaimFacts
    excludeTitles: string[]
    from?: IdeaSeed
    occasions: Occasion[]
    language: PostLanguage | null
    profile: StudioProfile
    signal: AbortSignal
    sources: StudioSources
  }) => Promise<PostIdea[]>
  suggestOpenings: (
    input: OpeningsSubject & {
      previous?: readonly string[]
      /** The product the idea is about: the only product facts an opening may use. */
      product?: StudioProduct
      language: PostLanguage | null
      profile: StudioProfile
      signal: AbortSignal
    },
  ) => Promise<string[]>
  /** One idea per slot, with the format each post is made of; throws when a slot cannot be filled. */
  suggestPlan: (input: {
    claimFacts: IdeaClaimFacts
    excludeTitles: readonly string[]
    formats: readonly PostPlanFormat[]
    occasions: Occasion[]
    language: PostLanguage | null
    profile: StudioProfile
    signal: AbortSignal
    slots: PlanSlot[]
    sources: StudioSources
  }) => Promise<PostPlanSuggestion[]>
}

export type IdeaSeed = {
  channelPostId?: string
  date?: string
  linkUrl?: string
  productId?: string
  text?: string
}

/**
 * The guard's own inputs; `prepare` resolves the model and binds the model
 * calls. `choice` is the model the caller sent (or `null`): it decides the
 * output, so it is part of the guarded request and the same key with another
 * model is refused (422 `aiKeyReused`) instead of replaying the old answer.
 */
export type StudioRun<Ops = StudioModelOps> = Pick<
  GuardedAiRun<Ops, unknown>,
  "actorId" | "idempotencyKey" | "prepare" | "requestSignal"
> & { choice: { integrationId?: string; model?: string } | null }

export type Scope = { publishDestinationId: string; workspaceId: string }

/** Too little for ideas and plans, which never come from the catalog: no words about what the page sells and too few posts. */
export const needsIdeaDescription = (
  profile: StudioProfile,
  sources: StudioSources,
): boolean =>
  !profile.sells.value.trim() &&
  sources.recentPosts.length < PAGE_PROFILE_MIN_POSTS

/** What the page's data supports an idea to claim ("best seller", "customers often ask"). */
export const claimFactsOf = (sources: StudioSources): IdeaClaimFacts =>
  computeIdeaClaimFacts({
    comments: sources.comments,
    posts: sources.recentPosts,
    products: sources.products,
  })

/** What `runGuardedAiCall` takes from a run: the guard's own fields, not `choice`. */
export const guardOf = <Ops>({ choice: _choice, ...guard }: StudioRun<Ops>) =>
  guard

/**
 * The destination's stored profile, its name and the seller's standing
 * instructions, or an empty profile with the name (all that is known about a
 * new page). Every caller is AI use (a seller's action, a series run, a
 * plan's drafts), so a missing, failed or stale profile is queued for a build
 * (not waited for). Repeated callers do not repeat the paid build: the build
 * job's id is per destination and a failed one keeps it for the retry window
 * (`enqueueBuildPageProfile`).
 */
export async function studioProfileOf(scope: Scope): Promise<StudioProfile> {
  const [row, destination] = await Promise.all([
    publishDestinationProfileService.getForAiAction(scope),
    publishDestinationStateRepository.findById({
      id: scope.publishDestinationId,
      workspaceId: scope.workspaceId,
    }),
  ])
  return {
    ...(row?.data ?? EMPTY_PAGE_PROFILE_DATA),
    instructions: row?.instructions ?? [],
    pageName: destination?.name ?? null,
  }
}

/**
 * What an edit of a post's text keeps of the page it goes to: what the page
 * is about and its voice, plus the owner's standing instructions as one list.
 * Empty parts are `null`, so the writer leaves their block out.
 */
export async function pageWritingContextOf(scope: Scope): Promise<{
  ownerInstructions: string | null
  page: { about: string | null; voice: string | null } | null
}> {
  const profile = await studioProfileOf(scope)
  const about = profile.sells.value || null
  const voice = profile.voice.value || null
  const instructions = profile.instructions ?? []
  return {
    ownerInstructions:
      instructions.length > 0
        ? instructions.map((item) => `- ${item}`).join("\n")
        : null,
    page: about || voice ? { about, voice } : null,
  }
}
