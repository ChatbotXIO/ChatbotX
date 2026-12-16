import {
  channelPostManagementRepository,
  orderAnalyticsRepository,
  publishDestinationStateRepository,
} from "@chatbotx.io/database/repositories"
import type {
  ChannelProfileFacts,
  ChannelProfileResult,
} from "@chatbotx.io/utils/channel-profile"
import {
  channelPostMetricBits,
  hasMetricBit,
} from "@chatbotx.io/utils/post-metrics"
import type { PublisherKey } from "@chatbotx.io/utils/social-publisher"
import {
  channelPostCommentsService,
  type PostCommentCursor,
} from "../channel-post/comments.service"
import { notFoundException } from "../errors"
import { loadPublishCredentials } from "../publish-destination/credentials"
import { webshopService } from "../webshop/service"
import { productFacts } from "./product-facts"

export const PAGE_SOURCES_MAX_POSTS = 20
export const PAGE_SOURCES_POST_CAPTION_CHARS = 600
export const PAGE_SOURCES_MAX_COMMENTS = 60
/** Bound on the pages read to find those comments when the page's own replies crowd them out. */
const PAGE_SOURCES_MAX_COMMENT_PAGES = 5
export const PAGE_SOURCES_COMMENT_CHARS = 200
export const PAGE_SOURCES_MAX_PRODUCTS = 20
export const PAGE_SOURCES_SALES_WINDOW_DAYS = 90
/** Fewer posts than this and no page facts: there is nothing to build a profile from. */
export const PAGE_PROFILE_MIN_POSTS = 3

const DAY_MS = 86_400_000

export type PageFactsStatus = "ok" | "noPermission" | "unsupported"

export type PageSources = {
  channelFacts: ChannelProfileFacts | null
  factsStatus: PageFactsStatus
  /** The page's or account's display name; a weak hint of what it is about. */
  pageName: string | null
  /** Newest first. `commentCount` is what the channel reports for the post. */
  recentPosts: {
    caption: string
    commentCount: number | null
    id: string
    publishedAt: Date
  }[]
  /** Customers' comments (never the page's own replies), newest first, phone numbers masked. */
  comments: string[]
  products: {
    description: string | null
    id: string
    name: string
    price: string | null
    /** `null` when the workspace has no orders in the last 90 days. */
    unitsSold: number | null
  }[]
}

/** The channel call, injected so this package stays free of channel code. */
export type PageFactsOps = {
  read: (input: {
    accessToken: string
    externalId: string
    publisherKey: PublisherKey
  }) => Promise<ChannelProfileResult | { status: "unsupported" }>
}

type SourceProps = { publishDestinationId: string; workspaceId: string }

const cut = (value: string, max: number): string => value.trim().slice(0, max)

/** The page's own facts. A temporary channel error throws (the job retries); a credential problem is `noPermission`. */
const readFacts = async (
  props: SourceProps,
  ops: PageFactsOps,
): Promise<Pick<PageSources, "channelFacts" | "factsStatus">> => {
  const loaded = await loadPublishCredentials(props)
  if (!loaded.ok) {
    return { channelFacts: null, factsStatus: "noPermission" }
  }
  const { accessToken, destinationExternalId, publisherKey } =
    loaded.credentials
  const result = await ops.read({
    accessToken,
    externalId: destinationExternalId,
    publisherKey,
  })
  return result.status === "ok"
    ? { channelFacts: result.facts, factsStatus: "ok" }
    : { channelFacts: null, factsStatus: result.status }
}

/** Posts of the destination's inbox (one query), then the customers' comments on them (one call over all their ids). */
const readPostsAndComments = async (
  props: SourceProps & { inboxId: string | null },
): Promise<Pick<PageSources, "comments" | "recentPosts">> => {
  if (props.inboxId === null) {
    return { comments: [], recentPosts: [] }
  }
  const rows = await channelPostManagementRepository.list({
    filters: { hasComments: false, inboxIds: [props.inboxId] },
    limit: PAGE_SOURCES_MAX_POSTS,
    sort: "newest",
    workspaceId: props.workspaceId,
  })
  const recentPosts = rows.flatMap((row) =>
    row.caption?.trim() && row.publishedAt
      ? [
          {
            caption: cut(row.caption, PAGE_SOURCES_POST_CAPTION_CHARS),
            commentCount: hasMetricBit(
              row.metricsKnownMask,
              channelPostMetricBits.comments,
            )
              ? row.commentsCount
              : null,
            id: row.id,
            publishedAt: row.publishedAt,
          },
        ]
      : [],
  )
  if (recentPosts.length === 0) {
    return { comments: [], recentPosts }
  }
  // The list mixes in the page's own replies, so a limited page could be mostly
  // replies: read pages (newest first) until enough customer comments are in.
  const reader = await channelPostCommentsService.openReader({
    canViewEmailAndPhone: false,
    includeAvatars: false,
    postIds: recentPosts.map((post) => post.id),
    workspaceId: props.workspaceId,
  })
  const comments: string[] = []
  let cursor: PostCommentCursor | undefined
  for (
    let pages = 0;
    pages < PAGE_SOURCES_MAX_COMMENT_PAGES &&
    comments.length < PAGE_SOURCES_MAX_COMMENTS;
    pages += 1
  ) {
    const page = await reader.readPage({
      cursor,
      limit: PAGE_SOURCES_MAX_COMMENTS,
    })
    for (const item of page.items) {
      if (item.sender === "contact" && item.text?.trim()) {
        comments.push(cut(item.text, PAGE_SOURCES_COMMENT_CHARS))
      }
    }
    cursor = page.nextCursor
    if (!cursor) {
      break
    }
  }
  return {
    comments: comments.slice(0, PAGE_SOURCES_MAX_COMMENTS),
    recentPosts,
  }
}

/** What the shop shows (active, not add-on only, visible), in the shop's own order. */
const listShopProducts = async (workspaceId: string) =>
  (
    await webshopService.listProducts({
      page: 1,
      perPage: PAGE_SOURCES_MAX_PRODUCTS,
      workspaceId,
    })
  ).data.slice(0, PAGE_SOURCES_MAX_PRODUCTS)

/** The shop's products as facts, without the sales queries (a draft's prompt never reads units sold). */
export const readProductFacts = async (workspaceId: string) =>
  (await listShopProducts(workspaceId)).map(productFacts)

const readProducts = async (
  workspaceId: string,
  now: Date = new Date(),
): Promise<{ products: PageSources["products"] }> => {
  const products = await listShopProducts(workspaceId)
  if (products.length === 0) {
    return { products: [] }
  }
  // Units of exactly these products, any currency, in one grouped statement.
  const since = new Date(
    now.getTime() - PAGE_SOURCES_SALES_WINDOW_DAYS * DAY_MS,
  )
  const [sold, anyOrders] = await Promise.all([
    orderAnalyticsRepository.unitsSoldByProduct({
      productIds: products.map((product) => product.id),
      since,
      workspaceId,
    }),
    orderAnalyticsRepository.hasCountedOrders({ since, workspaceId }),
  ])
  const units = new Map(
    sold.map((row) => [row.productId, row.quantity] as const),
  )
  return {
    products: products.map((product) => ({
      ...productFacts(product),
      unitsSold: anyOrders ? (units.get(product.id) ?? 0) : null,
    })),
  }
}

/**
 * What the post studio reads on every call: posts, the customers' comments on
 * them and products, without the channel call for the page's own facts.
 */
export async function collectStudioSources(
  props: SourceProps,
): Promise<
  Pick<PageSources, "comments" | "pageName" | "products" | "recentPosts">
> {
  const destination = await publishDestinationStateRepository.findById({
    id: props.publishDestinationId,
    workspaceId: props.workspaceId,
  })
  if (!destination) {
    throw notFoundException("Publish destination not found.")
  }
  const [posts, products] = await Promise.all([
    readPostsAndComments({ ...props, inboxId: destination.inboxId }),
    readProducts(props.workspaceId),
  ])
  return { ...posts, ...products, pageName: destination.name }
}

/**
 * Everything the profile is built from, all of this workspace's: the page's
 * own facts, its recent posts and the customers' comments on them, and its
 * products with units sold. Each source is read by one query or service call
 * (never one per post or product); the sources run in parallel, except that
 * the comments need the post ids.
 */
export async function collectPageSources(
  props: SourceProps,
  ops: PageFactsOps,
): Promise<PageSources> {
  const [facts, rest] = await Promise.all([
    readFacts(props, ops),
    collectStudioSources(props),
  ])
  return { ...facts, ...rest }
}

const hasAnyFact = (facts: ChannelProfileFacts | null): boolean =>
  facts !== null && Object.values(facts).some((value) => value !== null)

/** Too little to build from: the model is not called and the profile is `thin`. */
export const isThinPageSources = (sources: PageSources): boolean =>
  sources.recentPosts.length < PAGE_PROFILE_MIN_POSTS &&
  !hasAnyFact(sources.channelFacts)
