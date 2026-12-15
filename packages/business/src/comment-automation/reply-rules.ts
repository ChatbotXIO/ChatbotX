import {
  type CommentAutomationType,
  type CommentReply,
  type CommentReplyRule,
  commentAutomationChannelSupportsPrivateReply,
  normalizeReplyTexts,
} from "@chatbotx.io/database/partials"

type ReplyLike = { type: string; value: string | null } | null | undefined

/** Every reply a write carries: the default pair and each rule's pair. */
export type AutomationReplies = {
  privateReply?: ReplyLike
  publicReply?: ReplyLike
  replyRules?: CommentReplyRule[] | null
}

/**
 * Every reply of an automation write with the form path it came from, so a
 * validation error points at the right field. One walk shared by the flow
 * lock, the flow existence check and the template remap.
 */
export function listAutomationReplies(
  replies: AutomationReplies,
): { path: string; reply: NonNullable<ReplyLike> }[] {
  const listed: { path: string; reply: NonNullable<ReplyLike> }[] = []
  if (replies.privateReply) {
    listed.push({ path: "privateReply", reply: replies.privateReply })
  }
  if (replies.publicReply) {
    listed.push({ path: "publicReply", reply: replies.publicReply })
  }
  for (const [index, rule] of (replies.replyRules ?? []).entries()) {
    listed.push({
      path: `replyRules.${index}.privateReply`,
      reply: rule.privateReply,
    })
    listed.push({
      path: `replyRules.${index}.publicReply`,
      reply: rule.publicReply,
    })
  }
  return listed
}

/**
 * Pins each rule's replies to what the channel and the post target can carry,
 * the same way the default pair is pinned:
 * - `value`/`values` of a text public reply kept in step (`normalizeReplyTexts`);
 * - no private reply where the channel has none (Threads);
 * - no `flow` private reply on TikTok (one comment-anchored message only);
 * - no public reply where a Live automation cannot post one (Instagram Live).
 */
export function normalizeReplyRulesForChannel(
  rules: CommentReplyRule[],
  props: { type: CommentAutomationType; allowPublicReply?: boolean },
): CommentReplyRule[] {
  const none: CommentReply = { type: "none", value: null }
  return rules.map((rule) => {
    let privateReply = rule.privateReply
    if (!commentAutomationChannelSupportsPrivateReply(props.type)) {
      privateReply = none
    } else if (props.type === "tiktok" && privateReply.type === "flow") {
      privateReply = none
    }
    const publicReply =
      props.allowPublicReply === false
        ? none
        : normalizeReplyTexts(rule.publicReply)
    return { ...rule, privateReply, publicReply }
  })
}
