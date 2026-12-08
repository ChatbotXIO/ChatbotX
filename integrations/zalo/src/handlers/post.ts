import {
  ChannelError,
  ChannelErrorCategory,
  type ChannelPostListItem,
  type PostHandlers,
} from "@chatbotx.io/sdk"
import { channelPostContentTypes } from "@chatbotx.io/utils/channel-post"
import {
  getZaloArticle,
  listZaloArticles,
  type ZaloArticle,
} from "../api/article"
import { ZALO_ARTICLE_PAGE_MAX } from "../constants"
import { mapToChannelError } from "../lib/error-mapper"
import type { ZaloAuthValue } from "../schema/definition"

/** The raw kind kept next to the neutral content type. */
const ZALO_ARTICLE_MEDIA_TYPE = "article"

/** An article Zalo shows to readers; any other status (hidden, draft) has no working link. */
const VISIBLE_STATUS = "show"

const NON_NEGATIVE_INTEGER = /^\d+$/

/**
 * The listing cursor is the offset of the next page. A value we did not issue
 * is a `PAYLOAD_INVALID` error, so the sync starts the listing again.
 */
const parseCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) {
    return 0
  }
  if (!NON_NEGATIVE_INTEGER.test(cursor)) {
    throw new ChannelError(
      "Invalid Zalo article cursor",
      ChannelErrorCategory.PAYLOAD_INVALID,
    )
  }
  return Number(cursor)
}

const blankToNull = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? ""
  return trimmed === "" ? null : trimmed
}

/**
 * An article in channel-neutral terms. The title is the caption (it is what
 * the contact recognises), the article link the permalink. Zalo reports no
 * comment or reaction counts for articles, so those stay unknown.
 */
export const toChannelPostListItem = (
  article: ZaloArticle,
): ChannelPostListItem => ({
  authorExternalId: null,
  authorName: null,
  caption: blankToNull(article.title) ?? blankToNull(article.description),
  commentsCount: null,
  contentType: channelPostContentTypes.enum.link,
  externalPostId: article.id,
  liveStatus: null,
  mediaType: ZALO_ARTICLE_MEDIA_TYPE,
  permalink: blankToNull(article.link_view),
  publishedAt: article.create_date ? new Date(article.create_date) : null,
  reactionsCount: null,
  sharesCount: article.total_share ?? null,
  thumbnailUrl:
    blankToNull(article.thumb) ?? blankToNull(article.cover?.photo_url),
  viewsCount: article.total_view ?? null,
})

const isVisible = (article: ZaloArticle): boolean =>
  article.status == null || article.status === VISIBLE_STATUS

const withChannelErrors = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read()
  } catch (error) {
    throw mapToChannelError(error)
  }
}

/**
 * The OA's articles, read for sending one to a contact (`channelPostShare`).
 * Zalo OA has no post comments through the API, so there is no
 * `listComments`, and the Posts menu does not list this channel.
 */
export const postHandlers: PostHandlers<ZaloAuthValue> = {
  listPosts: async ({ ctx, data }) => {
    const offset = parseCursor(data.cursor)
    const limit = Math.min(Math.max(data.limit, 1), ZALO_ARTICLE_PAGE_MAX)
    const { articles, total } = await withChannelErrors(() =>
      listZaloArticles(ctx.auth, { offset, limit }),
    )
    const nextOffset = offset + articles.length
    const hasMore =
      articles.length === limit && (total === null || nextOffset < total)
    return {
      items: articles.filter(isVisible).map(toChannelPostListItem),
      // A hidden or draft article's link no longer opens: the sync hides it.
      hiddenExternalPostIds: articles
        .filter((article) => !isVisible(article))
        .map((article) => article.id),
      nextCursor: hasMore ? String(nextOffset) : null,
    }
  },
  getPost: async ({ ctx, data }) => {
    const article = await withChannelErrors(() =>
      getZaloArticle(ctx.auth, data.postId),
    )
    if (!isVisible(article)) {
      throw new ChannelError(
        "Zalo article is not shown",
        ChannelErrorCategory.NOT_FOUND,
      )
    }
    return toChannelPostListItem(article)
  },
}
