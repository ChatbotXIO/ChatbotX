import { db } from "@chatbotx.io/database/client"
import type {
  CarouselKind,
  CarouselSuggestion,
} from "@chatbotx.io/database/partials"
import { socialPostSchedulingRepository } from "@chatbotx.io/database/repositories"
import { toLogSafeError } from "@chatbotx.io/logger"
import type { PostLength } from "@chatbotx.io/utils/post-format"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { resolvePostLanguage } from "@chatbotx.io/utils/post-language"
import { upcomingOccasions } from "@chatbotx.io/utils/post-occasions"
import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import {
  isVideoOnly,
  type PostReviewIssue,
  reviewIssuesOf,
} from "@chatbotx.io/utils/post-review"
import {
  addDays,
  GENERAL_POSTING_TIME,
  weekdayOf,
} from "@chatbotx.io/utils/posting-slots"
import { localDateOf, resolveZonedInstant } from "@chatbotx.io/utils/recurrence"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { mediaActionOf } from "../ai-media-job/media-action"
import { logger } from "../logger"
import { postAnalyticsService } from "../post-analytics/service"
import { socialPostingScheduleService } from "../social-post/posting-schedule.service"
import { earliestSchedule } from "../social-post/schedule-policy"
import { socialPostService } from "../social-post/service"
import type { SocialMediaInput } from "../social-post/types"
import { workspaceOccasionService } from "../workspace-occasion/service"
import { draftChosenIdea, loadIdeaChainInputs } from "./chosen-idea"
import { type FitVariant, fitAndCheck, MAX_FIT_CALLS } from "./fit-draft"
import { collectStudioSources } from "./page-sources"
import {
  findWorkspaceDestinations,
  runGuardedAiCall,
  socialPostAiService,
} from "./service"
import { findStudioProduct } from "./studio-product"
import {
  claimFactsOf,
  DRAFT_CALLS,
  deadlineFor,
  guardOf,
  IDEA_CALLS,
  IDEA_CHAIN_CALLS,
  type IdeaSeed,
  needsIdeaDescription,
  OCCASION_WINDOW_DAYS,
  OPENING_CALLS,
  type OpeningsSubject,
  type Scope,
  type StudioDraft,
  type StudioModelOps,
  type StudioRun,
  studioProfileOf,
} from "./studio-shared"
import { postTextLimitsFor } from "./text-limits"
import { targetsFromVariants } from "./variant-targets"

const STORYBOARD_CALLS = 2
const CAROUSEL_CALLS = 2
const VIDEO_PROMPT_CALLS = 1
const MAX_TIME_SUGGESTIONS = 3
const MAX_BEST_TIME_SUGGESTIONS = 2
const FREE_SLOT_LOOKUP = 10
/** Days ahead searched for an empty day and for the next turn of a best slot. */
const LOOKAHEAD_DAYS = 8

export type StudioTime = {
  at: string
  basis: "general" | "history"
  reason: "bestTime" | "emptyDay" | "nextFreeSlot"
}

export type SuggestIdeasResult =
  | { ideas: PostIdea[] }
  | { needsBusinessDescription: true }

export type AutoDraftResult =
  | { needsBusinessDescription: true }
  | {
      idea: PostIdea
      /** The product's image as a URL the post imports; empty when the idea has no product. */
      media: SocialMediaInput[]
      missingFacts: string[]
      opening: string
      /** Suggested scenes of a video; only when a destination takes video and no image. */
      scenes?: { text: string }[]
      time: StudioTime | null
      variants: StudioDraft["variants"]
    }

/** `weekdayOf` counts Sunday as 0; the best-times ranking counts it as 7 (ISO). */
const SUNDAY_ISO_WEEKDAY = 7

const pad = (value: number): string => String(value).padStart(2, "0")

class SocialPostStudioService {
  /**
   * Five ideas, or `needsBusinessDescription` when the page has nothing to
   * build ideas from (no description, fewer than 3 posts, no products) and the
   * seller gave no seed: the model is not called then. This is decided from
   * the data, not from the stored profile's `status`: a profile that was never
   * built (`builtAt === null`) carries a placeholder status.
   */
  async suggestIdeas(
    props: Scope & {
      country: string | null
      /** The workspace's time zone: the calendar days of the occasions are read in it. */
      timezone: string
      excludeTitles?: string[]
      from?: IdeaSeed
      /** The post's language (a BCP-47 code); omitted: the page's. */
      language?: string
      now?: Date
      run: StudioRun
    },
  ): Promise<SuggestIdeasResult> {
    const [profile, sources] = await Promise.all([
      studioProfileOf(props),
      collectStudioSources(props),
    ])
    if (!props.from && needsIdeaDescription(profile, sources)) {
      return { needsBusinessDescription: true }
    }
    const excludeTitles = props.excludeTitles ?? []
    const language = resolvePostLanguage({
      explicit: props.language,
      profile,
      sellerText: props.from?.text,
    })
    const ownDates = await workspaceOccasionService.list(props.workspaceId)
    const { ideas } = await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(IDEA_CALLS),
      produce: async (ops, signal) => ({
        ideas: await ops.suggestIdeas({
          claimFacts: claimFactsOf(sources),
          excludeTitles,
          from: props.from,
          language,
          occasions: upcomingOccasions({
            country: props.country,
            days: OCCASION_WINDOW_DAYS,
            from: props.now ?? new Date(),
            ownDates,
            timezone: props.timezone,
          }),
          profile,
          signal,
          sources,
        }),
      }),
      request: {
        choice: props.run.choice,
        destination: props.publishDestinationId,
        excludeTitles,
        from: props.from ?? null,
        language: props.language ?? null,
        op: "suggestIdeas",
      },
      workspaceId: props.workspaceId,
    })
    return { ideas }
  }

  /**
   * Three opening lines for an idea, or for the seller's own sentence (the
   * quick prompt). Only on request: one guarded paid call.
   */
  async suggestOpenings(
    props: Scope &
      OpeningsSubject & {
        /** The post's language (a BCP-47 code); omitted: the one the sentence asks for, else the page's. */
        language?: string
        previous?: string[]
        run: StudioRun
      },
  ): Promise<{ openings: string[] }> {
    const profile = await studioProfileOf(props)
    const subject: OpeningsSubject =
      "idea" in props ? { idea: props.idea } : { prompt: props.prompt }
    const language = resolvePostLanguage({
      explicit: props.language,
      profile,
      sellerText: "prompt" in subject ? subject.prompt : undefined,
    })
    const found =
      "idea" in subject && subject.idea.productId
        ? await findStudioProduct(props.workspaceId, subject.idea.productId)
        : null
    return await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(OPENING_CALLS),
      produce: async (ops, signal) => ({
        openings: await ops.suggestOpenings({
          ...subject,
          language,
          previous: props.previous,
          product: found?.product,
          profile,
          signal,
        }),
      }),
      request: {
        choice: props.run.choice,
        destination: props.publishDestinationId,
        ...subject,
        language: props.language ?? null,
        op: "suggestOpenings",
        previous: props.previous ?? [],
      },
      workspaceId: props.workspaceId,
    })
  }

  async draftFromIdea(
    props: Scope & {
      destinationIds: string[]
      /** `short` or `long`; omitted: each network's usual length. */
      format?: PostLength
      idea: PostIdea
      /** The post's language (a BCP-47 code); omitted: the page's. */
      language?: string
      opening?: string
      previous?: string[]
      /** Only the draft call is made, so a caller that binds just that one (the plan worker) can run it. */
      run: StudioRun<Pick<StudioModelOps, "draftFromIdea">>
    },
  ): Promise<StudioDraft> {
    const destinationIds = [...new Set(props.destinationIds)].sort()
    const [profile, targets, found] = await Promise.all([
      studioProfileOf(props),
      socialPostAiService.textTargetsForDestinations({
        destinationIds,
        workspaceId: props.workspaceId,
      }),
      props.idea.productId
        ? findStudioProduct(props.workspaceId, props.idea.productId)
        : Promise.resolve(null),
    ])
    const product = found?.product
    const language = resolvePostLanguage({ explicit: props.language, profile })
    return await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(DRAFT_CALLS),
      produce: async (ops, signal) =>
        await ops.draftFromIdea({
          format: props.format,
          idea: props.idea,
          language,
          opening: props.opening,
          previous: props.previous,
          product,
          profile,
          providerLimits: targets.limits,
          providers: targets.providers,
          signal,
        }),
      request: {
        choice: props.run.choice,
        destinationIds,
        format: props.format ?? null,
        idea: props.idea,
        language: props.language ?? null,
        op: "draftFromIdea",
        opening: props.opening,
        previous: props.previous ?? [],
      },
      workspaceId: props.workspaceId,
    })
  }

  /**
   * The slides of a carousel for a post text. Writes a suggestion only: no job
   * is created and nothing is saved (`createMedia` with `kind: "carousel"`
   * draws it).
   */
  async suggestCarousel(
    props: Scope & {
      kind?: CarouselKind
      /** The post's language (a BCP-47 code); omitted: the page's. */
      language?: string
      photoCount: number
      postText: string
      run: StudioRun
    },
  ): Promise<CarouselSuggestion> {
    const profile = await studioProfileOf(props)
    const language = resolvePostLanguage({ explicit: props.language, profile })
    return await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(CAROUSEL_CALLS),
      produce: async (ops, signal) =>
        await ops.suggestCarousel({
          kind: props.kind,
          language,
          photoCount: props.photoCount,
          postText: props.postText,
          profile,
          signal,
        }),
      request: {
        choice: props.run.choice,
        destination: props.publishDestinationId,
        kind: props.kind ?? null,
        language: props.language ?? null,
        op: "suggestCarousel",
        photoCount: props.photoCount,
        postText: props.postText,
      },
      workspaceId: props.workspaceId,
    })
  }

  /**
   * The shot description for an AI video, written from the post text; the
   * seller edits it before `createMedia` with `kind: "aiVideo"` spends money.
   * One model call; nothing is created or saved.
   */
  async writeVideoPrompt(
    props: Scope & {
      /** The frame shape of the video (`9:16`...), so the shot is composed for it. */
      aspect?: string
      hasStartImage: boolean
      /** The post's language (a BCP-47 code); omitted: the page's. */
      language?: string
      postText: string
      run: StudioRun
    },
  ): Promise<{ prompt: string }> {
    const profile = await studioProfileOf(props)
    const language = resolvePostLanguage({ explicit: props.language, profile })
    return await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(VIDEO_PROMPT_CALLS),
      produce: async (ops, signal) =>
        await ops.writeVideoPrompt({
          aspect: props.aspect,
          hasStartImage: props.hasStartImage,
          language,
          postText: props.postText,
          profile,
          signal,
        }),
      request: {
        choice: props.run.choice,
        aspect: props.aspect ?? null,
        destination: props.publishDestinationId,
        hasStartImage: props.hasStartImage,
        language: props.language ?? null,
        op: "writeVideoPrompt",
        postText: props.postText,
      },
      workspaceId: props.workspaceId,
    })
  }

  /**
   * What is wrong with a draft before it is saved. Missing facts come from the
   * `[...]` placeholders in the text; everything about media and the network
   * comes from `socialPostService.preview` (the engine behind `validate`) and
   * the publishing rules table, so no network is named here.
   */
  async reviewDraft(props: {
    linkUrl?: string | null
    media: SocialMediaInput[]
    /** `media` of a target replaces the post's files for that destination (`null` or omitted: the post's). */
    targets: {
      destinationId: string
      media?: SocialMediaInput[] | null
      text?: string | null
    }[]
    text: string | null
    workspaceId: string
  }): Promise<{ issues: PostReviewIssue[] }> {
    const missing = (destinationId: string | null, text: string | null) =>
      findPlaceholders(text ?? "").map(
        (name): PostReviewIssue => ({
          code: "missingFact",
          destinationId,
          detail: name,
        }),
      )
    const issues: PostReviewIssue[] =
      props.targets.length === 0
        ? missing(null, props.text)
        : props.targets.flatMap((target) =>
            missing(target.destinationId, target.text ?? props.text),
          )
    if (props.targets.length === 0) {
      return { issues }
    }
    const preview = await socialPostService.preview({
      content: {
        linkUrl: props.linkUrl,
        media: props.media,
        targets: props.targets,
        text: props.text,
      },
      workspaceId: props.workspaceId,
    })
    issues.push(...reviewIssuesOf(preview))
    return { issues }
  }

  /**
   * At most three times, from the destination's own history when there is
   * enough (`basis: "history"`), else from its posting schedule or the next
   * days with nothing queued (`basis: "general"`). Nothing is scheduled.
   */
  async suggestTimes(
    props: Scope & { now?: Date },
  ): Promise<{ suggestions: StudioTime[] }> {
    const now = props.now ?? new Date()
    const after = earliestSchedule(now)
    const [best, free] = await Promise.all([
      postAnalyticsService.bestTimes({
        destinationIds: [props.publishDestinationId],
        workspaceId: props.workspaceId,
      }),
      socialPostingScheduleService.freeSlots({
        after,
        destinationId: props.publishDestinationId,
        limit: FREE_SLOT_LOOKUP,
        workspaceId: props.workspaceId,
      }),
    ])
    const basis = best.status === "ok" ? "history" : "general"
    // The ranking's weekday and hour are in the workspace zone (`best.timezone`);
    // the schedule's free slots and empty days are in the destination's own zone.
    const timezone = free.timezone
    const startDate = localDateOf(after, timezone)
    const bestStartDate = localDateOf(after, best.timezone)

    const bestTimes: StudioTime[] =
      basis === "history"
        ? best.top.flatMap((slot) => {
            for (let offset = 0; offset < LOOKAHEAD_DAYS; offset++) {
              const date = addDays(bestStartDate, offset)
              if ((weekdayOf(date) || SUNDAY_ISO_WEEKDAY) !== slot.weekday) {
                continue
              }
              const at = resolveZonedInstant(
                date,
                `${pad(slot.hour)}:00`,
                best.timezone,
              )
              if (at.getTime() > after.getTime()) {
                return [
                  { at: at.toISOString(), basis, reason: "bestTime" as const },
                ]
              }
            }
            return []
          })
        : []
    const picked = bestTimes
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, MAX_BEST_TIME_SUGGESTIONS)
    const freeSlots = free.items.map(
      (at): StudioTime => ({
        at: at.toISOString(),
        basis,
        reason: "nextFreeSlot",
      }),
    )
    const suggestions = [...picked, ...freeSlots].filter(
      (item, index, all) => all.findIndex((x) => x.at === item.at) === index,
    )
    if (suggestions.length === 0) {
      suggestions.push(
        ...(await this.emptyDays({
          ...props,
          after,
          basis,
          startDate,
          timezone,
        })),
      )
    }
    return { suggestions: suggestions.slice(0, MAX_TIME_SUGGESTIONS) }
  }

  /** The next days with nothing queued on the destination, at the general posting hour. */
  private async emptyDays(
    props: Scope & {
      after: Date
      basis: StudioTime["basis"]
      startDate: string
      /** The destination's posting-schedule zone (the workspace's while it has none). */
      timezone: string
    },
  ): Promise<StudioTime[]> {
    const occupied = await socialPostSchedulingRepository.listOccupiedSlots(
      {
        after: props.after,
        destinationId: props.publishDestinationId,
        workspaceId: props.workspaceId,
      },
      db,
    )
    const busyDays = new Set(
      occupied.map((slot) => localDateOf(slot, props.timezone)),
    )
    const days: StudioTime[] = []
    for (let offset = 0; offset < LOOKAHEAD_DAYS; offset++) {
      const date = addDays(props.startDate, offset)
      const at = resolveZonedInstant(date, GENERAL_POSTING_TIME, props.timezone)
      if (!busyDays.has(date) && at.getTime() > props.after.getTime()) {
        days.push({
          at: at.toISOString(),
          basis: props.basis,
          reason: "emptyDay",
        })
      }
    }
    return days
  }

  /**
   * One idea, one opening and the draft for every destination, in a single
   * guarded call (one rate slot and one replay entry for the whole chain).
   * With a product on the idea the product's image comes along; the post
   * imports it from its URL when it is created.
   */
  async autoDraft(
    props: Scope & {
      country: string | null
      /** The workspace's time zone: the calendar days of the occasions are read in it. */
      timezone: string
      destinationIds: string[]
      /** `short` or `long`; omitted: each network's usual length. */
      format?: PostLength
      /** The post's language (a BCP-47 code); omitted: the page's. */
      language?: string
      now?: Date
      run: StudioRun<StudioModelOps & { fitVariant: FitVariant }>
    },
  ): Promise<AutoDraftResult> {
    const { workspaceId } = props
    const destinationIds = [...new Set(props.destinationIds)].sort()
    const [inputs, destinations] = await Promise.all([
      loadIdeaChainInputs(props),
      findWorkspaceDestinations({
        field: "destinationIds",
        ids: destinationIds,
        workspaceId,
      }),
    ])
    if (!inputs) {
      return { needsBusinessDescription: true }
    }
    const language = resolvePostLanguage({
      explicit: props.language,
      profile: inputs.profile,
    })
    const providerOf = new Map(
      destinations.map((item) => [item.id, item.provider] as const),
    )
    const providers = [...new Set(destinations.map((item) => item.provider))]
    const videoProviders = new Set(providers.filter(isVideoOnly))
    const chosen = await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(
        IDEA_CHAIN_CALLS +
          MAX_FIT_CALLS +
          (videoProviders.size > 0 ? STORYBOARD_CALLS : 0),
      ),
      produce: async (ops, signal) => {
        const { draft, found, idea, opening } = await draftChosenIdea({
          format: props.format,
          inputs,
          language,
          ops,
          providerLimits: postTextLimitsFor(providers),
          providers,
          signal,
          workspaceId,
        })
        const media: SocialMediaInput[] = found?.imageUrl
          ? [{ url: found.imageUrl }]
          : []
        // A version over its network's limit is shortened the same way a
        // draft from a sentence is, so the seller does not get a text they must cut.
        const variants = await fittedVariants({
          destinationIds,
          media,
          ops,
          providerOf,
          signal,
          variants: draft.variants,
          workspaceId,
        })
        // The scenes are an extra: a failed storyboard leaves them out and the
        // seller splits the text in the scene editor, the post is not lost.
        const videoText = variants.find((variant) =>
          videoProviders.has(variant.provider),
        )?.text
        let scenes: { text: string }[] | undefined
        if (videoText && mediaActionOf("video")) {
          try {
            scenes = (
              await ops.writeStoryboard({
                language,
                postText: videoText,
                profile: inputs.profile,
                signal,
              })
            ).scenes
          } catch (error) {
            if (signal.aborted) {
              throw error
            }
            logger.warn(
              { err: toLogSafeError(error), workspaceId },
              "auto draft: the video storyboard failed, the draft has no scenes",
            )
          }
        }
        return { idea, media, opening, scenes, variants }
      },
      request: {
        choice: props.run.choice,
        destinationIds,
        destination: props.publishDestinationId,
        format: props.format ?? null,
        language: props.language ?? null,
        op: "autoDraft",
      },
      workspaceId,
    })
    const times = await this.suggestTimes(props)
    return {
      idea: chosen.idea,
      media: chosen.media,
      missingFacts: [
        ...new Set(
          chosen.variants.flatMap((variant) => findPlaceholders(variant.text)),
        ),
      ],
      opening: chosen.opening,
      ...(chosen.scenes ? { scenes: chosen.scenes } : {}),
      time: times.suggestions[0] ?? null,
      variants: chosen.variants,
    }
  }
}

/**
 * The versions after `fitAndCheck`: one shortened by the model when its
 * network's limit is passed, else as written.
 */
async function fittedVariants(props: {
  destinationIds: string[]
  media: SocialMediaInput[]
  ops: { fitVariant: FitVariant }
  providerOf: ReadonlyMap<string, SocialProvider>
  signal: AbortSignal
  variants: StudioDraft["variants"]
  workspaceId: string
}): Promise<StudioDraft["variants"]> {
  const text = props.variants[0]?.text ?? ""
  const { draft } = await fitAndCheck({
    draft: {
      linkUrl: null,
      shared: props.media,
      targets: targetsFromVariants({
        destinationIds: props.destinationIds,
        fallbackText: text,
        providerOf: props.providerOf,
        variants: props.variants,
      }),
      text,
    },
    ops: props.ops,
    providerOf: props.providerOf,
    signal: props.signal,
    workspaceId: props.workspaceId,
  })
  return props.variants.map((variant) => {
    const target = draft.targets.find(
      (item) => props.providerOf.get(item.destinationId) === variant.provider,
    )
    return target?.text ? { ...variant, text: target.text } : variant
  })
}

export const socialPostStudioService = new SocialPostStudioService()
