import { failure } from "@chatbotx.io/utils/meta-graph-errors"
import {
  LOOKUP_SINCE_KEY,
  type SocialPublishFailed,
  type SocialPublishResult,
  type SocialPublishStatusRequest,
  startPostLookup,
} from "@chatbotx.io/utils/social-publisher"
import { z } from "zod"
import { logger } from "./lib/logger"
import { callGraph } from "./publisher-graph"

/**
 * Finds a post whose publish answer was lost, by reading the Page itself, so it
 * is neither published twice nor left unrecorded. Docs:
 * - `GET /{page-id}/feed` lists the Page's posts (id, message, created_time);
 *   at most 100 per request; unpublished posts are listed too (`is_published`):
 *   https://developers.facebook.com/docs/pages-api/posts and
 *   https://developers.facebook.com/docs/graph-api/reference/page/feed/
 * - `GET /{page-id}/stories` lists stories (post_id, creation_time, media_type,
 *   url), filtered by `since`:
 *   https://developers.facebook.com/documentation/video-api/page-stories-api
 * No page documents how soon a new post is listed, so one empty read proves
 * nothing: the post counts as missing only after `ABSENT_READS_NEEDED` reads
 * that are `LOOKUP_POLL_MS` apart (10 minutes in all).
 */

const ABSENT_READS_KEY = "absentReads"
const ABSENT_READS_NEEDED = 5
const LOOKUP_POLL_MS = 2 * 60 * 1000
const FEED_PAGE_SIZE = 100
/** Facebook's clock and ours may differ a little. */
const CLOCK_SKEW_MS = 2 * 60 * 1000
const MS_PER_SECOND = 1000

/** Read failures that pass on their own; the processing timeout bounds the wait. */
const TEMPORARY_READ_FAILURES: readonly SocialPublishFailed["category"][] = [
  "networkError",
  "rateLimited",
  "unknown",
]

type LookupAnswer =
  | { kind: "absent" | "unclear" }
  | { externalPostId: string; kind: "found"; permalink: string | null }
  | { failure: SocialPublishFailed; kind: "unreadable" }

const feedSchema = z.object({
  data: z.array(
    z.object({
      created_time: z.string(),
      from: z.object({ id: z.string() }).optional(),
      id: z.string(),
      is_published: z.boolean().optional(),
      message: z.string().optional(),
      permalink_url: z.string().optional(),
    }),
  ),
})

const storiesSchema = z.object({
  data: z.array(
    z.object({ creation_time: z.coerce.number(), media_type: z.string() }),
  ),
})

const unreadableAnswer = (): LookupAnswer => ({
  failure: failure(
    "unknown",
    "invalid_response",
    "Facebook answered the post lookup in an unknown form.",
    false,
  ),
  kind: "unreadable",
})

/** The text without its spacing, which Facebook may change. */
const withoutSpaces = (text: string): string =>
  text.normalize("NFC").replace(/\s+/g, "")

/** Letters and digits only: a post that matches like this but not exactly may be ours, changed by Facebook. */
const lettersOnly = (text: string): string =>
  withoutSpaces(text).replace(/[^\p{L}\p{N}]+/gu, "")

const lookUpFeed = async (
  request: SocialPublishStatusRequest,
  since: number,
): Promise<LookupAnswer> => {
  const read = await callGraph({
    accessToken: request.accessToken,
    method: "GET",
    params: {
      fields: "id,message,created_time,permalink_url,is_published,from{id}",
      limit: String(FEED_PAGE_SIZE),
    },
    path: `${request.destinationExternalId}/feed`,
  })
  if (!read.ok) {
    return { failure: read.failure, kind: "unreadable" }
  }
  const parsed = feedSchema.safeParse(read.data)
  if (!parsed.success) {
    return unreadableAnswer()
  }
  const posts = parsed.data.data
  const recent = posts.filter(
    (post) => new Date(post.created_time).getTime() >= since,
  )
  // A full page of newer posts may hide ours, or a second one like it, behind it.
  if (recent.length >= FEED_PAGE_SIZE) {
    return { kind: "unclear" }
  }
  const own = recent.filter(
    (post) =>
      post.is_published !== false &&
      (!post.from || post.from.id === request.destinationExternalId),
  )
  const text = withoutSpaces(request.text ?? "")
  if (text === "") {
    // Nothing tells this post from another one made meanwhile.
    return { kind: own.length > 0 ? "unclear" : "absent" }
  }
  const [match, second] = own.filter(
    (post) => withoutSpaces(post.message ?? "") === text,
  )
  const letters = lettersOnly(text)
  const hasNearMatch =
    !match &&
    letters !== "" &&
    own.some((post) => lettersOnly(post.message ?? "") === letters)
  if (second || hasNearMatch) {
    return { kind: "unclear" }
  }
  if (match) {
    return {
      externalPostId: match.id,
      kind: "found",
      permalink: match.permalink_url ?? null,
    }
  }
  return { kind: "absent" }
}

/** A story has no text to compare: any photo story made since then needs a person. */
const lookUpStories = async (
  request: SocialPublishStatusRequest,
  since: number,
): Promise<LookupAnswer> => {
  const read = await callGraph({
    accessToken: request.accessToken,
    method: "GET",
    params: { since: String(Math.floor(since / MS_PER_SECOND)) },
    path: `${request.destinationExternalId}/stories`,
  })
  if (!read.ok) {
    return { failure: read.failure, kind: "unreadable" }
  }
  const parsed = storiesSchema.safeParse(read.data)
  if (!parsed.success) {
    return unreadableAnswer()
  }
  const candidates = parsed.data.data.filter(
    (story) =>
      story.media_type === "photo" &&
      story.creation_time * MS_PER_SECOND >= since,
  )
  return { kind: candidates.length > 0 ? "unclear" : "absent" }
}

/** An answer that does not prove the post was refused starts the lookup instead of a blind retry. */
export const lookUpWhenUnanswered = (
  result: SocialPublishResult,
  startedAt: Date,
): SocialPublishResult => {
  if (result.status !== "failed" || result.provablyNotCreated) {
    return result
  }
  logger.warn(
    { category: result.category, code: result.code },
    "facebook publisher: no clear answer, looking for the post on the Page",
  )
  return {
    continuation: startPostLookup(startedAt),
    retryAfterMs: LOOKUP_POLL_MS,
    status: "pending",
  }
}

/** One lookup step: adopts the post, reads again later, allows a new attempt, or leaves it to a person. */
export const lookUpPost = async (
  request: SocialPublishStatusRequest,
): Promise<SocialPublishResult> => {
  const { continuation } = request
  const since = Number(continuation[LOOKUP_SINCE_KEY]) - CLOCK_SKEW_MS
  const again = (next: Record<string, string>): SocialPublishResult => ({
    continuation: next,
    retryAfterMs: LOOKUP_POLL_MS,
    status: "pending",
  })
  const answer =
    request.contentType === "story"
      ? await lookUpStories(request, since)
      : await lookUpFeed(request, since)
  if (answer.kind === "found") {
    return {
      externalPostId: answer.externalPostId,
      permalink: answer.permalink,
      status: "published",
    }
  }
  if (answer.kind === "unreadable") {
    return TEMPORARY_READ_FAILURES.includes(answer.failure.category)
      ? again(continuation)
      : { ...answer.failure, provablyNotCreated: false }
  }
  if (answer.kind === "unclear") {
    return failure(
      "unknown",
      "post_lookup_unclear",
      "Facebook did not confirm the post and the Page has a post that may be it. Check the Page, then mark it published or retry.",
      false,
    )
  }
  if (request.contentType === "video") {
    // A video is listed only once processed, so "not listed" proves nothing.
    return again(continuation)
  }
  const absentReads = Number(continuation[ABSENT_READS_KEY] ?? 0) + 1
  return absentReads < ABSENT_READS_NEEDED
    ? again({ ...continuation, [ABSENT_READS_KEY]: String(absentReads) })
    : failure(
        "networkError",
        "post_not_on_page",
        "Facebook did not confirm the post and it is not on the Page.",
        true,
      )
}
