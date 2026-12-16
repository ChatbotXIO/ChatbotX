import type { SocialPostCreatedVia } from "@chatbotx.io/database/partials"
import { socialPostRepository } from "@chatbotx.io/database/repositories"
import type { AiMediaJobModel } from "@chatbotx.io/database/types"
import { toLogSafeError } from "@chatbotx.io/logger"
import {
  type PostFormat,
  takesThreadParts,
} from "@chatbotx.io/utils/post-format"
import {
  type PostLanguage,
  resolvePostLanguage,
} from "@chatbotx.io/utils/post-language"
import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import { isInferredContentType } from "@chatbotx.io/utils/post-publishing"
import { acceptsImages, isVideoOnly } from "@chatbotx.io/utils/post-review"
import { resolveZonedInstant } from "@chatbotx.io/utils/recurrence"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { toSafeWebUrl } from "@chatbotx.io/utils/web-url"
import { postStudioActionByMediaKind } from "@chatbotx.io/worker-config"
import { z } from "zod"
import { aiMediaJobService } from "../ai-media-job/service"
import { ChatbotXException, validationException } from "../errors"
import { logger } from "../logger"
import { socialPostAiStudioService } from "../social-post/ai-studio.service"
import { requestHash } from "../social-post/hash"
import { MediaImportSession } from "../social-post/media"
import { emitSocialPostChanged } from "../social-post/notify"
import { socialPostScheduleService } from "../social-post/schedule.service"
import {
  SOCIAL_POST_CHANGED_MEANWHILE_CODE,
  socialPostService,
} from "../social-post/service"
import type { SocialPostDto, SocialPostIssue } from "../social-post/types"
import { findWorkspaceTimezone } from "../social-post/workspace-timezone"
import {
  signatureReserve,
  socialPostSnippetService,
} from "../social-post-snippet/service"
import { resolvePostAiImageModel } from "./ai-choice.service"
import type { StudioAssistantOps } from "./assistant.service"
import {
  draftChosenIdea,
  type IdeaChainInputs,
  loadIdeaChainInputs,
} from "./chosen-idea"
import { resolveDestinations } from "./destinations"
import {
  type Draft,
  type FitVariant,
  fitAndCheck,
  MAX_FIT_CALLS,
} from "./fit-draft"
import { readProductFacts } from "./page-sources"
import { importProductImage } from "./product-image"
import {
  type StoredResearch,
  type StudioResearchOps,
  socialPostResearchService,
} from "./research.service"
import { findWorkspaceDestinations, runGuardedAiCall } from "./service"
import { socialPostStudioService } from "./studio.service"
import { findStudioProduct } from "./studio-product"
import {
  deadlineFor,
  guardOf,
  IDEA_CHAIN_CALLS,
  type StudioModelOps,
  type StudioProduct,
  type StudioProfile,
  type StudioRun,
  studioProfileOf,
} from "./studio-shared"
import { postTextLimitsFor, threadPieceLimitFor } from "./text-limits"
import {
  followSharedText,
  targetsFromVariants,
  threadTargets,
} from "./variant-targets"

/**
 * The longest thread part the writer may return: the signature ends the last
 * part after writing, and parts are never shortened afterwards, so every part
 * leaves room for it (the writer gets one limit for all parts).
 */
const threadPartLimit = (
  providers: readonly SocialProvider[],
  signature: string | null,
): number | undefined => {
  const limit = threadPieceLimitFor(providers)
  return limit ? limit - signatureReserve(signature) : undefined
}

/** The model's calls to write one post from a sentence: the first and its retry. */
const GENERATE_CALLS = 2
/** The content check's code for a destination that needs more files than the draft has. */
const MEDIA_MISSING_CODE = "mediaTooFew"
const URL_IN_SENTENCE = /https?:\/\/[^\s<>"]+/i
const URL_TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]+$/
const ZONED_INSTANT = /(?:Z|[+-]\d{2}:?\d{2})$/i
const LOCAL_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/

/** What the model decided for one post (the AI package's `GeneratedPost`); code fills in the rest. */
export type StudioGeneratedPost = {
  productId: string | null
  /** The pieces of a thread, the head first; empty unless `format` was `thread`. */
  thread: string[]
  /** ISO 8601 instant the seller's sentence asked for, already checked to be in the future; else `null`. */
  requestedTime: string | null
  text: string
  variants: { provider: SocialProvider; text: string }[]
}

/** The model calls of `createDraftPost`, bound to the model the caller resolved. */
export type StudioPostOps = StudioModelOps &
  StudioResearchOps &
  StudioAssistantOps & {
    fitVariant: FitVariant
    generatePost: (input: {
      format?: PostFormat
      language: PostLanguage | null
      now: Date
      /** The opening the seller chose (`suggestOpenings` with `prompt`); the first sentence of every text. */
      opening?: string
      products: StudioProduct[]
      profile: StudioProfile
      /** The seller's sentence; a draft without one is written from an idea the AI chose (`draftChosenIdea`). */
      prompt: string
      providerLimits: { limit: number; provider: SocialProvider }[]
      providers: SocialProvider[]
      /** Web findings the seller chose (quoted evidence for general statements only), each with its pages' titles. */
      research?: { sources: string[]; text: string }[]
      signal: AbortSignal
      threadPieceLimit?: number
      threadPieces?: number
      timezone: string
    }) => Promise<StudioGeneratedPost>
    /** The AI the calls are bound to; returned to the caller as `aiUsed`. */
    used: { model: string; provider: string }
  }

/** One thing the content check found, per destination: the final check's issues, unfiltered. */
export type DraftPostIssue = Pick<
  SocialPostIssue,
  "code" | "destinationId" | "field" | "message"
>

export type DraftPostResult = {
  /** The AI that wrote it; `null` when the draft is an earlier call's (same key) and no AI is chosen now. */
  aiUsed: StudioPostOps["used"] | null
  /** Every issue the content check found, per destination; the draft can be scheduled only when there is none. */
  issues: DraftPostIssue[]
  /** Media Library files attached to the draft now (a product's image is imported when the draft is made). */
  mediaFileIds: string[]
  /** An image job that will attach its file to the draft when it finishes; `null` when none was started. */
  mediaJobId: string | null
  /** What the seller still has to do, one plain sentence each. Empty when the draft can be scheduled as it is. */
  missing: string[]
  nextActions: { procedure: string; why: string }[]
  /** The shop product the post is about, when the AI named one; `null` otherwise or on a replay by key. */
  productId: string | null
  socialPostId: string
  /** The web pages the research behind the text came from; empty without research or on a replay by key. */
  sources: { title: string; url: string }[]
  /** ISO 8601 instant written as the draft's planned time; nothing is scheduled. */
  suggestedTime: string | null
  variants: { destinationId: string; provider: SocialProvider; text: string }[]
}

/** The link the seller wrote in their own sentence, never one the model wrote. */
const linkInSentence = (prompt: string | null): string | null => {
  const found = URL_IN_SENTENCE.exec(prompt ?? "")?.[0]
  return found
    ? toSafeWebUrl(found.replace(URL_TRAILING_PUNCTUATION, ""))
    : null
}

/**
 * `when` as an instant: ISO 8601 with a zone, or a local date and time (read in
 * the workspace's zone). Anything else, or a time that is not in the future, is
 * 422 before any model call is paid for.
 */
const parseWhen = (when: string, timezone: string, now: Date): Date => {
  const text = when.trim()
  const local = LOCAL_DATE_TIME.exec(text)
  const at = local
    ? resolveZonedInstant(local[1], local[2], timezone)
    : new Date(ZONED_INSTANT.test(text) ? text : Number.NaN)
  if (Number.isNaN(at.getTime())) {
    throw validationException(
      "when",
      "`when` must be an ISO 8601 date and time such as 2026-12-06T19:00:00+07:00 (without an offset it is read in the workspace time zone).",
    )
  }
  if (at.getTime() <= now.getTime()) {
    throw validationException("when", "`when` is in the past.")
  }
  return at
}

/** One plain sentence per thing that stops the draft from being published: placeholders left, and every issue the check found. */
const missingSentences = (props: {
  issues: readonly DraftPostIssue[]
  names: readonly string[]
  /** `<page name> (<channel>)` per destination id. */
  labelOf: ReadonlyMap<string, string>
  /** An image job for the draft is running: a missing image is being made, not asked for. */
  mediaPending: boolean
  /** The channel of each destination id. */
  providerOf: ReadonlyMap<string, SocialProvider>
}): string[] => [
  ...new Set([
    ...(props.names.length > 0
      ? [
          `The text still has ${props.names.map((name) => `[${name}]`).join(", ")}: the AI does not invent facts. Ask the seller, then put the real value in the text.`,
        ]
      : []),
    ...props.issues.map((issue) => {
      const label = props.labelOf.get(issue.destinationId) ?? "A destination"
      const provider = props.providerOf.get(issue.destinationId)
      // An image job does not satisfy a channel that takes no image (video only).
      return props.mediaPending &&
        issue.code === MEDIA_MISSING_CODE &&
        provider &&
        acceptsImages(provider)
        ? `An image is being made for ${label}.`
        : `${label}: ${issue.message}`
    }),
  ]),
]

/** Schedule or publish is offered only when nothing is left to fix. */
const nextActionsOf = (props: {
  mediaJobId: string | null
  missing: readonly string[]
}): DraftPostResult["nextActions"] => [
  ...(props.mediaJobId
    ? [
        {
          procedure: "socialPostsAi.getMedia",
          why: "The image is being made; it is attached to the draft when it is ready (watch `mediaJobId`).",
        },
      ]
    : []),
  ...(props.missing.length > 0
    ? [
        {
          procedure: "socialPosts.update",
          why: "Fix what `missing` lists (see `issues` per destination), then schedule the draft.",
        },
      ]
    : [
        {
          procedure: "socialPosts.update",
          why: "Schedule it: send `scheduledAt` (`suggestedTime` is a good time).",
        },
        { procedure: "socialPosts.publish", why: "Or publish it now." },
      ]),
]

/** The result from the stored post (the same for a new draft and for a replay by the caller's key). */
const describePost = (props: {
  aiUsed: DraftPostResult["aiUsed"]
  issues: readonly SocialPostIssue[]
  mediaJobId: string | null
  post: SocialPostDto
  productId: string | null
  sources?: DraftPostResult["sources"]
  suggestedTime: string | null
}): DraftPostResult => {
  const { post } = props
  const providerOf = new Map(
    post.targets.map((target) => [target.destination.id, target.provider]),
  )
  const labelOf = new Map(
    post.targets.map((target) => [
      target.destination.id,
      `${target.destination.name} (${target.provider})`,
    ]),
  )
  const issues = props.issues.map(
    ({ code, destinationId, field, message }) => ({
      code,
      destinationId,
      field,
      message,
    }),
  )
  const names = [
    ...new Set(
      [
        post.text ?? "",
        ...post.targets.map((t) => t.textOverride ?? ""),
      ].flatMap(findPlaceholders),
    ),
  ]
  const missing = missingSentences({
    issues,
    labelOf,
    mediaPending: props.mediaJobId !== null,
    names,
    providerOf,
  })
  return {
    aiUsed: props.aiUsed,
    issues,
    mediaFileIds: post.media.flatMap((file) =>
      file.mediaLibraryFileId ? [file.mediaLibraryFileId] : [],
    ),
    mediaJobId: props.mediaJobId,
    missing,
    nextActions: nextActionsOf({ mediaJobId: props.mediaJobId, missing }),
    productId: props.productId,
    socialPostId: post.id,
    sources: props.sources ?? [],
    suggestedTime: props.suggestedTime,
    variants: post.targets.map((target) => ({
      destinationId: target.destination.id,
      provider: target.provider,
      text: target.textOverride ?? post.text ?? "",
    })),
  }
}

/**
 * The findings the seller kept (every finding with at least one kept source;
 * all of them when no source was picked), each with its pages' titles, and
 * those pages.
 */
const chosenEvidence = (
  research: StoredResearch,
  sourceIds: readonly string[] | undefined,
): {
  findings: { sources: string[]; text: string }[]
  sources: { title: string; url: string }[]
} => {
  const kept = new Set(sourceIds ?? research.sources.map((source) => source.id))
  const byId = new Map(research.sources.map((source) => [source.id, source]))
  const findings = research.findings.flatMap((finding) => {
    const pages = finding.sourceIds.flatMap((id) => {
      const page = kept.has(id) ? byId.get(id) : undefined
      return page ? [page] : []
    })
    return pages.length > 0 ? [{ pages, text: finding.text }] : []
  })
  const used = new Map(
    findings.flatMap((finding) => finding.pages.map((page) => [page.id, page])),
  )
  return {
    findings: findings.map((finding) => ({
      sources: finding.pages.map((page) => page.title),
      text: finding.text,
    })),
    sources: [...used.values()].map(({ title, url }) => ({ title, url })),
  }
}

type DraftPostProps = {
  author: { createdById: string | null; createdVia: SocialPostCreatedVia }
  /**
   * The caller sent its own `idempotencyKey`: the draft is then also keyed in
   * the database (`ai-draft:<guard key>`), which outlives the 10-minute replay
   * window and a lost Redis entry. Derived keys keep the 10-minute window only.
   */
  callerSentKey: boolean
  /** Who is asking (`token:<id>` or `user:<id>`), for the image job's own repeat check. */
  caller: string
  /** The workspace's country, for the occasions an idea may be about when there is no sentence. */
  country: string | null
  /**
   * The destinations as the caller sent them (ids, page or channel names);
   * omitted: `resolveDestinations`' default (the latest post's). Resolved here,
   * after the caller's own key is looked up, so a retry finds its draft even
   * when the default or a page name has changed since.
   */
  destinations?: string[]
  /** The post's language (a BCP-47 code); omitted: the one the prompt asks for, else the page's. */
  language?: string
  /** `product`: the product's image, free; `auto`: that, else a paid AI image; `none`: nothing. */
  media: "product" | "auto" | "none"
  now?: Date
  /** `short`, `long` or `thread`; needs a `prompt`. Omitted: the AI chooses the length. */
  format?: PostFormat
  /** The opening the seller chose; needs a `prompt`. */
  opening?: string
  prompt: string | null
  /** Web research to write from (`research`), with the sources the seller kept; needs a `prompt`. */
  research?: { researchId: string; sourceIds?: string[] }
  run: StudioRun<StudioPostOps>
  /** With `format: "thread"`: the pieces, the head included. */
  threadPieces?: number
  /** A signature snippet id; omitted: the workspace's default; `null`: none. */
  signatureId?: string | null
  when?: string
  workspaceId: string
}

/** The draft's text and the product it is about, before the code fills in the rest. */
type WrittenPost = {
  found: Awaited<ReturnType<typeof findStudioProduct>>
  generated: StudioGeneratedPost
}

/** A draft without a sentence on a page with too little for the AI to choose a topic. */
export const NEEDS_BUSINESS_DESCRIPTION_CODE = "needsBusinessDescription"

/** Stored files as a content input names them (a file that left the library is dropped). */
const libraryFilesOf = (
  media: SocialPostDto["media"],
): { mediaLibraryFileId: string }[] =>
  media.flatMap(({ mediaLibraryFileId }) =>
    mediaLibraryFileId ? [{ mediaLibraryFileId }] : [],
  )

class SocialPostDraftService {
  /**
   * One sentence (or none) to a saved draft, in one guarded call: the model
   * writes the text per channel type and may name a product and a time; code
   * fills in everything else (see the output contract in the plan, step 1a) and
   * saves it through `socialPostService.create`. Never schedules or publishes.
   *
   * Idempotency: the draft is created INSIDE the guarded call. The guard
   * reserves its key (`SET NX`) before anything is paid for, so two identical
   * calls at once run one body (the second gets 409 `aiRequestInProgress`) and
   * a repeat within 10 minutes replays the stored result with the same
   * `socialPostId`. Nothing that can throw runs after the post is stored (the
   * image job and the realtime event are best effort), so a failed call never
   * leaves a draft behind that a retry would duplicate.
   */
  async create(props: DraftPostProps): Promise<DraftPostResult> {
    const { workspaceId } = props
    const now = props.now ?? new Date()
    // What decides the output, as the caller sent it; the guard checks it
    // against the key. The raw `when` is used (not its instant), so a replay
    // after that time has passed still finds the draft.
    const keyedRequest = {
      choice: props.run.choice,
      destinations: props.destinations ?? null,
      media: props.media,
      op: "createDraftPost",
      prompt: props.prompt,
      when: props.when ?? null,
      // Only when sent, so a call without one keeps the key it always had.
      ...(props.language ? { language: props.language } : {}),
      ...(props.signatureId === undefined
        ? {}
        : { signatureId: props.signatureId }),
      ...(props.opening ? { opening: props.opening } : {}),
      ...(props.format ? { format: props.format } : {}),
      ...(props.research ? { research: props.research } : {}),
      ...(props.threadPieces ? { threadPieces: props.threadPieces } : {}),
    }
    // With the caller's own key the draft is also keyed in the database. The
    // request is part of that key: the same key with another body is not a
    // replay (the guard answers 422 `aiKeyReused` inside its window).
    const postKey = props.callerSentKey
      ? `ai-draft:${await requestHash({ key: props.run.idempotencyKey, request: keyedRequest })}`
      : null
    const earlier = postKey ? await this.replayOf(props, postKey) : null
    if (earlier) {
      return earlier
    }
    // In the caller's order: the first one is the primary (profile, times).
    const destinationIds = await resolveDestinations({
      destinations: props.destinations,
      workspaceId,
    })
    // A derived key names the request, not what it resolved to: the resolved
    // destinations are added, so a call made after the default changed is a
    // new call. The caller's own key names the call whatever it resolves to.
    const idempotencyKey = props.callerSentKey
      ? props.run.idempotencyKey
      : await requestHash({ destinationIds, key: props.run.idempotencyKey })
    // Resolved before anything is paid for: an expired research costs no model call.
    const evidence = props.research
      ? chosenEvidence(
          await socialPostResearchService.find({
            researchId: props.research.researchId,
            workspaceId,
          }),
          props.research.sourceIds,
        )
      : null
    // Resolved before anything is paid for: a wrong id costs no model call.
    const signature = await socialPostSnippetService.signatureForNewPost({
      signatureId: props.signatureId,
      workspaceId,
    })
    const timezone = await findWorkspaceTimezone(workspaceId)
    const when = props.when ? parseWhen(props.when, timezone, now) : null
    const destinations = await findWorkspaceDestinations({
      field: "destinations",
      ids: destinationIds,
      workspaceId,
    })
    const scope = { publishDestinationId: destinationIds[0], workspaceId }
    // Without a sentence the AI chooses the topic the one way it does it
    // everywhere (`draftChosenIdea`), so its ideas are checked the same way.
    const chain =
      props.prompt === null
        ? await this.ideaChainOf({
            ...scope,
            country: props.country,
            now,
            timezone,
          })
        : null
    const [profile, products] = chain
      ? [chain.profile, []]
      : await Promise.all([
          studioProfileOf(scope),
          readProductFacts(workspaceId),
        ])
    const language = resolvePostLanguage({
      explicit: props.language,
      profile,
      sellerText: props.prompt,
    })
    // The draft keeps only a language of its own; the page's is read again each time.
    const postLanguage =
      language?.source === "post" ? (language.code ?? undefined) : undefined
    const providers = [...new Set(destinations.map((item) => item.provider))]
    const providerOf = new Map(
      destinations.map((item) => [item.id, item.provider] as const),
    )
    const providerLimits = postTextLimitsFor(providers)
    return await runGuardedAiCall({
      ...guardOf(props.run),
      deadlineSeconds: deadlineFor(
        (chain ? IDEA_CHAIN_CALLS : GENERATE_CALLS) + MAX_FIT_CALLS,
      ),
      idempotencyKey,
      produce: async (ops, signal) => {
        const written = chain
          ? await this.writeFromChosenIdea({
              chain,
              language,
              ops,
              providerLimits,
              providers,
              signal,
              workspaceId,
            })
          : await this.writeFromSentence({
              language,
              format: props.format,
              now,
              opening: props.opening,
              ops,
              products,
              profile,
              prompt: props.prompt ?? "",
              providerLimits,
              providers,
              research: evidence?.findings,
              signal,
              threadPieceLimit: threadPartLimit(providers, signature),
              threadPieces: props.threadPieces,
              timezone,
              workspaceId,
            })
        const { found, generated } = written
        const session = new MediaImportSession(workspaceId)
        const productImage =
          props.media === "none"
            ? []
            : await importProductImage(session, found?.imageUrl)
        const save = async () => {
          const draft: Draft = {
            linkUrl: linkInSentence(props.prompt) ?? found?.linkUrl ?? null,
            shared: productImage,
            targets:
              generated.thread.length > 0
                ? threadTargets({
                    destinationIds,
                    joined: generated.text,
                    providerOf,
                    takesParts: takesThreadParts,
                    thread: generated.thread,
                  })
                : targetsFromVariants({
                    destinationIds,
                    fallbackText: generated.text,
                    providerOf,
                    variants: generated.variants,
                  }),
            text: generated.text,
          }
          const checked = await fitAndCheck({
            draft,
            ops,
            providerOf,
            signal,
            signature,
            workspaceId,
          })
          const plannedAt =
            when ??
            (generated.requestedTime
              ? new Date(generated.requestedTime)
              : await this.firstSuggestion({ ...scope, now }))
          const post = await socialPostService.create({
            afterWrite: plannedAt
              ? await socialPostScheduleService.prepareDraftTime({
                  plannedAt,
                  workspaceId,
                })
              : undefined,
            // The composer shows the sentence and offers the product's images, on any device.
            aiStudio: {
              language: postLanguage,
              productId: found ? (generated.productId ?? undefined) : undefined,
              prompt: props.prompt ?? "",
              ...(evidence?.sources.length
                ? { sources: evidence.sources }
                : {}),
            },
            createdById: props.author.createdById,
            createdVia: props.author.createdVia,
            idempotencyKey: postKey,
            linkUrl: checked.draft.linkUrl,
            media: checked.draft.shared,
            ...followSharedText(checked.draft),
            workspaceId,
          })
          return { checked, plannedAt, post }
        }
        const { checked, plannedAt, post } = await save().catch(
          async (error: unknown) => {
            // Nothing was stored: the picture just imported belongs to no post.
            await session.cleanup()
            throw error
          },
        )
        // The draft is stored: nothing below may throw (a retry would make a second one).
        const mediaJobId =
          props.media === "auto" && checked.draft.shared.length === 0
            ? await this.startImageJob({
                actorId: props.author.createdById,
                caller: props.caller,
                language: postLanguage,
                publishDestinationId: scope.publishDestinationId,
                socialPostId: post.id,
                text: checked.draft.text,
                workspaceId,
              })
            : null
        if (mediaJobId) {
          await this.rememberImageJob({
            mediaJobId,
            socialPostId: post.id,
            workspaceId,
          })
        }
        await emitSocialPostChanged({
          socialPostId: post.id,
          status: post.status,
          workspaceId,
        })
        return describePost({
          aiUsed: ops.used,
          issues: checked.issues,
          mediaJobId,
          post,
          productId: found ? generated.productId : null,
          sources: evidence?.sources,
          suggestedTime: plannedAt ? plannedAt.toISOString() : null,
        })
      },
      request: { ...keyedRequest, when: when?.toISOString() ?? null },
      workspaceId,
    })
  }

  /**
   * Keeps the draft's image job with the post, so the composer shows its
   * progress on any device. Best effort: the draft is already stored, and the
   * finished image is attached to it either way.
   */
  private async rememberImageJob(input: {
    mediaJobId: string
    socialPostId: string
    workspaceId: string
  }): Promise<void> {
    try {
      await socialPostAiStudioService.update({
        id: input.socialPostId,
        patch: { mediaJobId: input.mediaJobId },
        workspaceId: input.workspaceId,
      })
    } catch (error) {
      logger.warn(
        { ...input, err: toLogSafeError(error) },
        "Could not keep the draft's image job with the post",
      )
    }
  }

  /**
   * A draft already made with the caller's key, rebuilt from the stored post
   * with no model call (the guard's 10-minute window may be over, or its Redis
   * entry lost). The AI is only named when one can still be chosen; the image
   * job of the first call is not known any more.
   */
  private async replayOf(
    props: DraftPostProps,
    postKey: string,
  ): Promise<DraftPostResult | null> {
    const { workspaceId } = props
    const found = await socialPostRepository.findByIdempotencyKey({
      idempotencyKey: postKey,
      workspaceId,
    })
    if (!found) {
      return null
    }
    const post = await socialPostService.get({ id: found.id, workspaceId })
    const [preview, ops] = await Promise.all([
      socialPostService.preview({
        content: {
          linkUrl: post.linkUrl,
          media: libraryFilesOf(post.media),
          targets: post.targets.map((target) => ({
            contentType: target.contentType,
            destinationId: target.destination.id,
            media: target.overridesMedia ? libraryFilesOf(target.media) : null,
            options: target.options,
            firstComment:
              target.parts.find((part) => part.kind === "firstComment") ?? null,
            parts: target.parts.filter((part) => part.kind === "threadPart"),
            text: target.textOverride,
          })),
          text: post.text,
        },
        workspaceId,
      }),
      props.run.prepare({ paid: () => undefined }).catch(() => null),
    ])
    return describePost({
      aiUsed: ops?.used ?? null,
      issues: preview.flatMap((target) => target.issues),
      mediaJobId: null,
      post,
      productId: null,
      suggestedTime: post.scheduledAt?.toISOString() ?? null,
    })
  }

  /** The page's material for the AI to choose a topic; 422 `needsBusinessDescription` when there is too little. */
  private async ideaChainOf(
    props: Parameters<typeof loadIdeaChainInputs>[0],
  ): Promise<IdeaChainInputs> {
    const chain = await loadIdeaChainInputs(props)
    if (!chain) {
      throw new ChatbotXException(
        "The page has too little information for the AI to choose a topic. Send `prompt` (what to post about), or describe what the business sells with `updatePageProfile`.",
        NEEDS_BUSINESS_DESCRIPTION_CODE,
        422,
      )
    }
    return chain
  }

  /** One post from the seller's sentence: the model may also name a product and a time. */
  private async writeFromSentence(
    props: Parameters<StudioPostOps["generatePost"]>[0] & {
      ops: StudioPostOps
      workspaceId: string
    },
  ): Promise<WrittenPost> {
    const { ops, workspaceId, ...input } = props
    const generated = await ops.generatePost(input)
    return {
      found: generated.productId
        ? await findStudioProduct(workspaceId, generated.productId)
        : null,
      generated,
    }
  }

  /** One post from the idea the AI chose itself (`draftChosenIdea`). */
  private async writeFromChosenIdea(props: {
    chain: IdeaChainInputs
    language: PostLanguage | null
    ops: StudioPostOps
    providerLimits: { limit: number; provider: SocialProvider }[]
    providers: SocialProvider[]
    signal: AbortSignal
    workspaceId: string
  }): Promise<WrittenPost> {
    const { draft, found, idea } = await draftChosenIdea({
      inputs: props.chain,
      language: props.language,
      ops: props.ops,
      providerLimits: props.providerLimits,
      providers: props.providers,
      signal: props.signal,
      workspaceId: props.workspaceId,
    })
    return {
      found,
      generated: {
        productId: found ? idea.productId : null,
        requestedTime: null,
        text: draft.variants[0]?.text ?? "",
        thread: [],
        variants: draft.variants,
      },
    }
  }

  private async firstSuggestion(props: {
    now: Date
    publishDestinationId: string
    workspaceId: string
  }): Promise<Date | null> {
    const { suggestions } = await socialPostStudioService.suggestTimes(props)
    return suggestions[0] ? new Date(suggestions[0].at) : null
  }

  /**
   * An image job that attaches its file to this draft when it finishes
   * (`attachToSocialPostId`, read by `attachFinishedMediaToDraft`). Only when
   * this build has an image handler and an AI that can draw is connected;
   * otherwise, and on any failure, `null` and the draft is kept as it is.
   * Never an AI-shot video (it costs money and needs the seller's consent).
   */
  private async startImageJob(props: {
    actorId: string | null
    caller: string
    language?: string
    publishDestinationId?: string
    socialPostId: string
    text: string
    workspaceId: string
  }): Promise<string | null> {
    try {
      if (
        !(
          postStudioActionByMediaKind.image &&
          (await resolvePostAiImageModel({ workspaceId: props.workspaceId }))
        )
      ) {
        return null
      }
      const job = await aiMediaJobService.create({
        actorId: props.actorId,
        aspect: "1:1",
        attachToSocialPostId: props.socialPostId,
        caller: props.caller,
        kind: "image",
        language: props.language,
        publishDestinationId: props.publishDestinationId,
        text: props.text,
        workspaceId: props.workspaceId,
      })
      return job.id
    } catch (error) {
      // A busy queue is the seller's to retry; anything else is worth a look.
      const expected = error instanceof ChatbotXException
      logger[expected ? "info" : "warn"](
        { err: toLogSafeError(error), socialPostId: props.socialPostId },
        "draft post: the image job was not started",
      )
      return null
    }
  }
}

export const socialPostDraftService = new SocialPostDraftService()

const attachTarget = z.object({ attachToSocialPostId: z.string().min(1) })

/**
 * Called by the worker after a media job's `finish` was accepted. When the job
 * was made for a draft (its input names it), attaches the finished files to
 * that draft, but only if the draft is still what the flow made: still a
 * draft, and no destination with files or follow-ups of its own. That the post
 * is unchanged since this read is checked under the post's row lock
 * (`onlyIfUnchangedSince`, the `updatedAt` this read saw), so a seller who
 * saved anything (text, media, a first comment) meanwhile is never overwritten.
 * An image becomes the post's shared files, when it has none. A video becomes
 * the OWN file of each destination that takes video only (read from the
 * publishing rules, no network is named); the shared files stay, and with no
 * such destination it becomes the shared file when the post has none.
 * Returns whether the files were attached. Never throws: a failure here must
 * not fail the job (the files stay in the library).
 */
export async function attachFinishedMediaToDraft(
  job: Pick<
    AiMediaJobModel,
    "id" | "input" | "resultFileIds" | "workspaceId"
  > & { kind?: AiMediaJobModel["kind"] },
): Promise<boolean> {
  const target = attachTarget.safeParse(job.input)
  if (!target.success || job.resultFileIds.length === 0) {
    return false
  }
  const { workspaceId } = job
  const id = target.data.attachToSocialPostId
  try {
    const post = await socialPostService.get({ id, workspaceId })
    const untouched =
      post.status === "draft" &&
      post.targets.every(
        (item) => !item.overridesMedia && item.parts.length === 0,
      )
    const files = job.resultFileIds.map((mediaLibraryFileId) => ({
      mediaLibraryFileId,
    }))
    const ownsVideo = (item: (typeof post.targets)[number]) =>
      job.kind === "video" && isVideoOnly(item.provider)
    // A type the seller chose (a story, a reel) differs from what the post's
    // current files and link make; it stays. One that only followed them is
    // left out, so it follows the attached file.
    const chosenContentType = (item: (typeof post.targets)[number]) =>
      isInferredContentType(item.contentType, {
        hasLink: Boolean(post.linkUrl),
        media: post.media,
        provider: item.provider,
      })
        ? {}
        : { contentType: item.contentType }
    const hasVideoTargets = post.targets.some(ownsVideo)
    const attachShared = !hasVideoTargets && post.media.length === 0
    if (!(untouched && (hasVideoTargets || attachShared))) {
      return false
    }
    const updated = await socialPostService.update({
      id,
      ...(attachShared ? { media: files } : {}),
      onlyIfUnchangedSince: post.updatedAt,
      targets: post.targets.map((item) => ({
        ...chosenContentType(item),
        destinationId: item.destination.id,
        ...(ownsVideo(item) ? { media: files } : {}),
        options: item.options,
        text: item.textOverride,
      })),
      workspaceId,
    })
    await emitSocialPostChanged({
      socialPostId: id,
      status: updated.status,
      workspaceId,
    })
    return true
  } catch (error) {
    const picked =
      error instanceof ChatbotXException &&
      error.code === SOCIAL_POST_CHANGED_MEANWHILE_CODE
    logger[picked ? "info" : "warn"](
      { err: toLogSafeError(error), jobId: job.id, socialPostId: id },
      "draft post: the finished media was not attached",
    )
    return false
  }
}
