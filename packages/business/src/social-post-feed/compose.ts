import type {
  SocialPostFeedAiTextMode,
  SocialPostFeedTemplatesByProvider,
  SocialProvider,
} from "@chatbotx.io/database/partials"
import {
  FeedTemplateError,
  renderTemplate,
} from "@chatbotx.io/utils/feed-template"
import { logger } from "../logger"
import { composeSignedText } from "../social-post-snippet/service"
import { POST_FEED_POST_TEXT_MAX } from "./limits"
import { type FeedTemplateSource, feedTemplateData } from "./template-data"
import { renderFeedText, truncateText } from "./text"
import {
  registeredFeedAiModelChecker,
  registeredFeedPostWriter,
} from "./writer"

/** Why a post was written from the template although the feed asks for AI. */
export const FEED_AI_FALLBACK_NOTE = "aiFallback"
/** The template could not be rendered for this item. */
export const FEED_TEMPLATE_FAILED_CODE = "templateError"

export type FeedTemplateSyntaxName = "legacy" | "v2"

export type ComposeFeedFeed = {
  aiInstructions: string | null
  aiIntegrationId: string | null
  aiModel: string | null
  /** With `aiWrite`: one shared AI text, or one per network (`perNetwork`). */
  aiTextMode: SocialPostFeedAiTextMode
  aiWrite: boolean
  id: string
  templateSyntax: FeedTemplateSyntaxName
  /** Text per network (`v2` only); a network without one uses `textTemplate`. */
  templatesByProvider?: SocialPostFeedTemplatesByProvider
  textTemplate: string
  workspaceId: string
}

export type ComposeFeedItem = FeedTemplateSource & { itemKey: string }

export type ComposedFeedText = {
  /** Set to {@link FEED_AI_FALLBACK_NOTE} when AI was asked for and the template was used. */
  note: string | null
  /**
   * The text of a network that differs from the shared text (signature
   * included; may be empty): its own template, or with `perNetwork` AI its own
   * AI text (its template when that network's call failed). A shared AI text
   * sets none.
   */
  providerTexts: Partial<Record<SocialProvider, string>>
  /** The rendered text, signature included. */
  text: string
}

/**
 * The template filled in with an item, as plain text. A `legacy` template is
 * read the way it always was (`{title}`); a `v2` one goes through the template
 * language. The v2 result is NOT cut to a length: the platform's own rules
 * decide whether it fits, and a post that does not fit is recorded, never
 * silently shortened. Throws {@link FeedTemplateError} for a v2 template that
 * cannot be rendered.
 */
export const renderFeedTemplate = (input: {
  image?: string | null
  item: FeedTemplateSource
  syntax: FeedTemplateSyntaxName
  template: string
  timeZone: string
}): string =>
  input.syntax === "legacy"
    ? renderFeedText(input.template, input.item)
    : renderTemplate(
        input.template,
        feedTemplateData(input.item, input.image ?? input.item.image),
        { timeZone: input.timeZone },
      )

/** The model's text always carries the item's link: it is the point of the post. */
const withLink = (text: string, link: string | null): string =>
  link && !text.includes(link) ? `${text}\n${link}` : text

/**
 * The text of the post an item becomes: the feed's template, or, when the feed
 * asks for it, AI text that takes the rendered template as its brief: ONE
 * shared text, or with `aiTextMode: "perNetwork"` one text per network (one
 * call per distinct network, each with its own replay key, so a retry pays
 * only for the networks that failed). Never throws for an AI problem (no
 * writer, a provider failure, a rate limit, empty output): that text falls
 * back to its template and the note says so. A template error propagates
 * ({@link FeedTemplateError}) so the item is recorded.
 */
export const composeFeedText = async (input: {
  destinationIds: string[]
  feed: ComposeFeedFeed
  image?: string | null
  item: ComposeFeedItem
  /** The networks of the destinations the post goes to (each provider template is rendered once). */
  providers?: readonly SocialProvider[]
  signature: string | null
  /** Distinguishes a test send from the item's real post. */
  purpose: "post" | "test"
  timeZone: string
}): Promise<ComposedFeedText> => {
  const { feed, item } = input
  const providers = [...new Set(input.providers ?? [])]
  const rendered = renderFeedTemplate({
    image: input.image,
    item,
    syntax: feed.templateSyntax,
    template: feed.textTemplate,
    timeZone: input.timeZone,
  })
  // Each network's own template. Rendered only where its text is used: a
  // template that cannot be rendered must not stop a post that never needs it.
  const renderOwnTemplates = (): Map<SocialProvider, string> =>
    new Map(
      providers.flatMap((provider) => {
        const template =
          feed.templateSyntax === "v2"
            ? feed.templatesByProvider?.[provider]
            : undefined
        return template
          ? [
              [
                provider,
                renderFeedTemplate({
                  image: input.image,
                  item,
                  syntax: "v2",
                  template,
                  timeZone: input.timeZone,
                }),
              ] as const,
            ]
          : []
      }),
    )
  const sign = (value: string): string =>
    input.signature && value ? composeSignedText(value, input.signature) : value
  const write = (provider: SocialProvider | null, brief: string) =>
    writeWithAi({
      brief,
      destinationIds: input.destinationIds,
      feed,
      item,
      provider,
      purpose: input.purpose,
    })
  const providerTexts: Partial<Record<SocialProvider, string>> = {}

  if (
    feed.aiWrite &&
    feed.aiTextMode === "perNetwork" &&
    providers.length > 0
  ) {
    const shared = sign(rendered)
    const templateOf = renderOwnTemplates()
    let failed = false
    for (const provider of providers) {
      const template = templateOf.get(provider) ?? rendered
      const written = await write(provider, template)
      failed ||= written === null
      const own = sign(written ?? template)
      if (own !== shared) {
        providerTexts[provider] = own
      }
    }
    return {
      note: failed ? FEED_AI_FALLBACK_NOTE : null,
      providerTexts,
      text: shared,
    }
  }

  const written = feed.aiWrite ? await write(null, rendered) : null
  const shared = sign(written ?? rendered)
  if (written === null) {
    for (const [provider, template] of renderOwnTemplates()) {
      const own = sign(template)
      if (own !== shared) {
        providerTexts[provider] = own
      }
    }
  }
  return {
    note: feed.aiWrite && written === null ? FEED_AI_FALLBACK_NOTE : null,
    providerTexts,
    text: shared,
  }
}

/**
 * One AI text for the item (for one network when `provider` is set), with the
 * item's link, cut to the post limit; `null` when it could not be written (the
 * caller uses the template). Only a template error is thrown.
 */
const writeWithAi = async (input: {
  brief: string
  destinationIds: string[]
  feed: ComposeFeedFeed
  item: ComposeFeedItem
  provider: SocialProvider | null
  purpose: "post" | "test"
}): Promise<string | null> => {
  const { feed, item, provider } = input
  const write = registeredFeedPostWriter()
  try {
    if (!write) {
      throw new Error("No feed post writer is registered")
    }
    // A stale or foreign integration id is never used: it must resolve inside this workspace.
    if (feed.aiIntegrationId && feed.aiModel) {
      const usable = await registeredFeedAiModelChecker()?.({
        integrationId: feed.aiIntegrationId,
        model: feed.aiModel,
        workspaceId: feed.workspaceId,
      })
      if (!usable) {
        throw new Error("The feed's AI integration is not usable here")
      }
    }
    const key = `feed-${input.purpose}:${feed.id}:${item.itemKey}`
    const written = await write({
      actorId: feed.id,
      brief: input.brief || null,
      destinationIds: input.destinationIds,
      // One key per network, so a retry replays the networks already written.
      idempotencyKey: provider ? `${key}:${provider}` : key,
      instructions: feed.aiInstructions,
      integrationId: feed.aiIntegrationId,
      item: { link: item.link, summary: item.summary, title: item.title },
      model: feed.aiModel,
      provider,
      workspaceId: feed.workspaceId,
    })
    return (
      truncateText(
        withLink(written.trim(), item.link),
        POST_FEED_POST_TEXT_MAX,
      ) || null
    )
  } catch (err) {
    if (err instanceof FeedTemplateError) {
      throw err
    }
    logger.warn(
      { err, feedId: feed.id, provider },
      "social-post feed: AI writing failed, the template is used",
    )
    return null
  }
}
