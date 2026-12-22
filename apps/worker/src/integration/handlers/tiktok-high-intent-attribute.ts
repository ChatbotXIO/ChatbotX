// Kept apart from the handler so the comment-automation reply gate can read
// the key without importing the handler's database and queue dependencies.

/**
 * The key `receiveTiktokHighIntentComment` merges into the comment message's
 * `contentAttributes`, and the one the comment-automation private-reply gate
 * reads back. One jsonb key, merged DB-side, so it cannot clobber `postId` —
 * which `{{last_post_id}}` depends on.
 */
export const TIKTOK_HIGH_INTENT_ATTRIBUTE = "tiktokHighIntent"

export type TiktokHighIntentAttribute = {
  /** ISO-8601; when TikTok's classifier reported the comment, not when written. */
  at: string
  isFollower?: boolean
  /** Epoch seconds the comment was posted, for the 48-hour send window. */
  commentedAt: number
}
