import type { ContactProfileSnapshot } from "@chatbotx.io/sdk"

/**
 * TikTok's `is_follower` ("Whether the General TikTok Account follows the
 * TikTok Account ... in the conversation") as the contact's relationship fact.
 * Nothing when the payload does not say: unknown is never stored as false.
 * `timestampMs` is the event's own time, when the payload has one.
 */
export const toTiktokFollowSnapshot = (
  isFollower: boolean | undefined,
  timestampMs?: number,
): ContactProfileSnapshot | undefined =>
  typeof isFollower === "boolean"
    ? {
        followsBusiness: isFollower,
        businessFollowsContact: null,
        accountVerified: null,
        followerCount: null,
        ...(timestampMs
          ? { observedAt: new Date(timestampMs).toISOString() }
          : {}),
      }
    : undefined
