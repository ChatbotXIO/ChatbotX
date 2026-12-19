import {
  type CommentAutomationType,
  type CommentExcludeKeywordsType,
  type CommentIncludeKeywords,
  type CommentPost,
  type CommentReply,
  type CommentReplyAfter,
  type CommentReplyRule,
  captionHasAnyHashtag,
  isHashtagCommentAutomation,
  isLiveCommentAutomation,
  liveCommentCapabilities,
  resolveReplyTexts,
} from "@chatbotx.io/database/partials"
import type { CommentAutomationModel } from "@chatbotx.io/database/types"
import { normalizeForMatch } from "@chatbotx.io/utils/normalize-for-match"

const RANDOM_DELAY_MINUTES: Record<string, number> = {
  randomWithin3Minutes: 3,
  randomWithin5Minutes: 5,
  randomWithin10Minutes: 10,
  randomWithin20Minutes: 20,
  randomWithin30Minutes: 30,
  randomWithin60Minutes: 60,
}

// Facebook post ids are composite `{pageId}_{storyId}`. The published/ads/reels
// pickers store that composite form (reels via the video's `post_id` — the bare
// video id never equals the webhook's story id), but users pasting an id
// manually often omit the `{pageId}_` prefix. Compare on the trailing story id
// (unique) so both forms match the webhook `post_id`.
export function normalizePostId(id: string): string {
  const idx = id.indexOf("_")
  return idx === -1 ? id : id.slice(idx + 1)
}

// The leading half of a composite id — the object the comment hangs off
// (`{objectId}_{commentId}`). A bare id (Instagram) has no leading half and so
// answers itself, which reduces the comparison in `isCommentReply` to
// `parentId === commentId` — something no comment can satisfy. Instagram
// therefore never takes that branch.
function objectIdOf(id: string): string {
  const idx = id.indexOf("_")
  return idx === -1 ? id : id.slice(0, idx)
}

/**
 * Whether an automation's post targeting covers this comment.
 *
 * Live comments and post comments are disjoint audiences: a Live automation
 * answers only comments on a live broadcast, and an `all` automation skips
 * them, so a viewer is never answered by both. An explicit `postIds` list is
 * the exception — a post the user pasted by id is answered whatever it is.
 */
export function matchPost(
  post: CommentPost,
  postId: string,
  isLive: boolean,
): boolean {
  if (post.type === "live") {
    return isLive
  }
  if (post.type !== "postIds") {
    return !isLive
  }
  const target = normalizePostId(postId)
  return post.value.some((v) => v === postId || normalizePostId(v) === target)
}

/**
 * Run order of a comment's automations, lowest first: `postIds` (specific
 * posts), then `hashtags`, then every broad target (`all`, `published`,
 * `ads`, `reels`, `live`).
 */
function postTargetPriority(post: CommentPost): number {
  if (post.type === "postIds") {
    return 0
  }
  if (post.type === "hashtags") {
    return 1
  }
  return 2
}

/**
 * Whether an automation with this target, once it takes a comment, stops every
 * automation after it from running on that comment. Specific-post and hashtag
 * automations are the narrow, deliberate setups; a broad one never blocks.
 */
export function isExclusivePostTarget(post: CommentPost): boolean {
  return postTargetPriority(post) < 2
}

/**
 * The automations in the order the loop runs them: specific posts first, then
 * hashtags, then all posts. Stable, so ties keep the query's order
 * (oldest first).
 */
export function sortByPostTargetPriority<T extends { post: CommentPost }>(
  automations: T[],
): T[] {
  return [...automations].sort(
    (a, b) => postTargetPriority(a.post) - postTargetPriority(b.post),
  )
}

/**
 * Which of the (already sorted) automations this run evaluates: the one
 * `onlyAutomationId` names (a replay or a run resumed after AI moderation), or
 * every one ranked after `startAfterAutomationId` (the follow-up run when that
 * resumed automation declined). None if that automation is gone.
 */
export function selectAutomationsToRun<T extends { id: string }>(
  automations: T[],
  scope: { onlyAutomationId?: string; startAfterAutomationId?: string },
): T[] {
  if (scope.onlyAutomationId) {
    return automations.filter(
      (automation) => automation.id === scope.onlyAutomationId,
    )
  }
  if (scope.startAfterAutomationId) {
    const index = automations.findIndex(
      (automation) => automation.id === scope.startAfterAutomationId,
    )
    return index === -1 ? [] : automations.slice(index + 1)
  }
  return automations
}

export type PostHashtagMatch = "matched" | "notMatched" | "captionUnavailable"

/**
 * The second half of the post gate, for a `hashtags` target only: whether the
 * post's caption carries one of the automation's hashtags. `matchPost` has
 * already let the comment through as "any non-live post"; this narrows it.
 * Any other target type answers `matched` without reading the caption.
 */
export async function matchPostHashtags(
  post: CommentPost,
  loadPostCaption: () => Promise<string | null>,
): Promise<PostHashtagMatch> {
  if (!isHashtagCommentAutomation(post)) {
    return "matched"
  }
  const caption = await loadPostCaption()
  if (caption === null) {
    return "captionUnavailable"
  }
  return captionHasAnyHashtag(caption, post.value) ? "matched" : "notMatched"
}

export function matchKeywords(
  includeKeywords: CommentIncludeKeywords,
  excludeKeywords: string[],
  message: string | undefined,
  excludeKeywordsType: CommentExcludeKeywordsType = "contain",
): boolean {
  const text = normalizeForMatch(message ?? "")
  const includeType = includeKeywords.type
  if (
    (includeType === "equal" || includeType === "contain") &&
    includeKeywords.value.length > 0
  ) {
    const kws = includeKeywords.value.map((k) => normalizeForMatch(k))
    if (includeType === "equal" && !kws.includes(text)) {
      return false
    }
    if (includeType === "contain" && !kws.some((k) => text.includes(k))) {
      return false
    }
  }
  const excluded = excludeKeywords
    .map((k) => normalizeForMatch(k.trim()))
    .filter(Boolean)
  if (excludeKeywordsType === "equal") {
    // Whole comment, trimmed — "ok " is the same comment as "ok".
    return !excluded.includes(text.trim())
  }
  return !excluded.some((k) => text.includes(k))
}

/** What a reply rule's condition may need from the comment, each read lazily. */
export type ReplyRuleComment = {
  message: string | undefined
  /** The phone number found in the comment, or `null`. */
  resolveCommentPhone: () => string | null
  /** How many accounts the comment tags (a Graph call on Facebook). */
  resolveMentionCount: () => Promise<number>
}

/**
 * The first reply rule whose condition the comment meets, in the order the
 * user arranged them, or `null` when none does (the automation's default
 * reply then applies). Keyword matching ignores case and accents, exactly as
 * `matchKeywords` does; the mention count is only read when a `mentions` rule
 * is reached.
 */
export async function matchReplyRule(
  rules: readonly CommentReplyRule[] | null | undefined,
  comment: ReplyRuleComment,
): Promise<CommentReplyRule | null> {
  if (!rules?.length) {
    return null
  }
  const text = normalizeForMatch(comment.message ?? "")
  for (const rule of rules) {
    const { condition } = rule
    if (condition.type === "keywords") {
      const keywords = condition.keywords
        .map((keyword) => normalizeForMatch(keyword.trim()))
        .filter(Boolean)
      const matched =
        condition.match === "equal"
          ? keywords.includes(text.trim())
          : keywords.some((keyword) => text.includes(keyword))
      if (matched) {
        return rule
      }
      continue
    }
    if (condition.type === "phoneNumber") {
      if (comment.resolveCommentPhone() !== null) {
        return rule
      }
      continue
    }
    if (
      condition.type === "mentions" &&
      (await comment.resolveMentionCount()) >= condition.minCount
    ) {
      return rule
    }
  }
  return null
}

/** `includeKeywords` that lets every comment through, for exclude-only checks. */
export const MATCH_EVERY_COMMENT: CommentIncludeKeywords = {
  type: "all",
  value: [],
}

/**
 * Whether the automation needs the comment's mention list to decide. Lets the
 * orchestrator skip the (on Facebook, possibly Graph-backed) lookup for every
 * automation that does not filter on mentions.
 */
export function needsMentionCount(
  includeKeywords: CommentIncludeKeywords,
): boolean {
  return includeKeywords.type === "mentions"
}

/**
 * "Comments when enough mentions": the comment must tag AT LEAST
 * `mentionCount` accounts — two people configured means a comment tagging two
 * or three qualifies, one tagging one does not. A `mentions` row with no count
 * (hand-built request) defaults to 1.
 */
export function matchMentionCount(
  includeKeywords: CommentIncludeKeywords,
  mentionCount: number,
): boolean {
  if (includeKeywords.type !== "mentions") {
    return true
  }
  return mentionCount >= (includeKeywords.mentionCount ?? 1)
}

// Facebook feed webhooks set parent_id on every comment: for a top-level
// comment it points at the post, and only a reply to another comment carries
// that comment's id instead.
//
// "Points at the post" is NOT reliably the same string as `post_id` — the
// composite Facebook puts in `parent_id` varies by post type. Two production
// payloads from one Page (2026-09-11):
//
//   reel   post_id   698869923319232_122151505431003083
//          parent_id 698869923319232_122151505431003083   identical
//   photo  post_id   698869923319232_122101949313003083
//          parent_id 39455509950714790_122101949313003083  leading half is the
//                                                          ALBUM, not the Page
//
// So a raw `parentId !== postId` reads every top-level comment on a photo post
// as a reply and, with the default `ignoreCommentReplies`, silently drops the
// whole automation. Both halves agree on the trailing story id, so compare on
// that like `matchPost` does.
//
// The `objectIdOf` comparison is a safety net for a bare `parent_id`, a shape
// no observed payload sends. It cannot misfire on a reply: a reply's
// `comment_id` stays anchored to the story (`{storyId}_{replyId}`) while its
// `parent_id` carries the parent comment's id, whose trailing half is that
// comment — never the story.
export function isCommentReply(
  parentId: string | undefined,
  postId: string,
  commentId: string,
): boolean {
  if (!parentId) {
    return false
  }
  const parent = normalizePostId(parentId)
  if (parent === normalizePostId(postId)) {
    return false
  }
  return parent !== objectIdOf(commentId)
}

export function willSendReply(reply: CommentReply): boolean {
  if (reply.type === "none") {
    return false
  }
  // A `text` reply can hold several messages, so it goes through the shared
  // resolver — reading `value` directly would call a multi-text reply empty and
  // skip the automation without a word. `flow` needs a flow id and `AIAgent`
  // the selected agent id, both in `value`.
  if (reply.type === "text") {
    return resolveReplyTexts(reply).length > 0
  }
  return Boolean(reply.value)
}

export function computeDelayMs(replyAfter: CommentReplyAfter): number {
  if (replyAfter.type === "immediately") {
    return 0
  }
  if (replyAfter.type === "seconds") {
    return replyAfter.value * 1000
  }
  if (replyAfter.type === "minutes") {
    return replyAfter.value * 60_000
  }
  if (replyAfter.type === "hours") {
    return replyAfter.value * 3_600_000
  }
  const minutes =
    RANDOM_DELAY_MINUTES[replyAfter.type as keyof typeof RANDOM_DELAY_MINUTES]
  return Math.floor(Math.random() * (minutes ?? 3) * 60_000)
}

/**
 * Strips what a Live automation's channel cannot do on a live comment before
 * the loop sees it, so a row written before the service normalized it — or
 * edited straight in the database — degrades to what Meta accepts instead of
 * firing calls Meta rejects (Instagram Live: no public reply, like, hide or
 * reply delay). Non-live automations pass through untouched.
 */
export function withLiveCapabilityLimits(
  automation: CommentAutomationModel,
  channelType: CommentAutomationType,
): CommentAutomationModel {
  if (!isLiveCommentAutomation(automation.post)) {
    return automation
  }
  const capabilities = liveCommentCapabilities(channelType)
  return {
    ...automation,
    publicReply: capabilities.publicReply
      ? automation.publicReply
      : { type: "none", value: null },
    replyRules: capabilities.publicReply
      ? automation.replyRules
      : (automation.replyRules ?? []).map((rule) => ({
          ...rule,
          publicReply: { type: "none", value: null },
        })),
    options: {
      ...automation.options,
      likeUserComment: capabilities.likeComment
        ? automation.options.likeUserComment
        : false,
      ignoreCommentReplies: capabilities.commentReplies
        ? automation.options.ignoreCommentReplies
        : false,
    },
    hideComments: capabilities.hideComments
      ? automation.hideComments
      : {
          ...automation.hideComments,
          all: false,
          hasPhoneNumber: false,
          hasImage: false,
          hasVideo: false,
          hasLink: false,
          hasKeywords: false,
          hasGif: false,
          hasEmoji: false,
        },
    replyAfter: capabilities.replyDelay
      ? automation.replyAfter
      : { type: "immediately", value: 0 },
  }
}
