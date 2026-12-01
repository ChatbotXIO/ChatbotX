import type { ContactInboxModel } from "@chatbotx.io/database/types"
import {
  type ContactInboxProfileSnapshot,
  resolveContactInboxProfileSnapshots,
} from "@chatbotx.io/variables/contact-profile-snapshot"

/** How long a contact read waits on the channel before the stored values stand in. */
const PROFILE_READ_TIMEOUT_MS = 3000

/**
 * The channel profile facts of a contact's inboxes (follower count, follows
 * business…), resolved the same way as the profile system fields: live from
 * the channel, else what the contact-inbox columns stored.
 */
export const readContactInboxProfiles = (
  contactInboxes: readonly ContactInboxModel[],
  workspaceId: string,
): Promise<ContactInboxProfileSnapshot[]> =>
  resolveContactInboxProfileSnapshots({
    contactInboxes,
    workspaceId,
    timeoutMs: PROFILE_READ_TIMEOUT_MS,
  })

/** The contact inboxes with the exposed profile facts (follows business, follower count) replaced by the resolved ones. */
export const withContactInboxProfiles = async <
  TContactInbox extends ContactInboxModel,
>(
  contactInboxes: readonly TContactInbox[],
  workspaceId: string,
): Promise<TContactInbox[]> => {
  const profiles = await readContactInboxProfiles(contactInboxes, workspaceId)
  const profileById = new Map(
    profiles.map((profile) => [profile.contactInboxId, profile]),
  )
  return contactInboxes.map((contactInbox) => {
    const profile = profileById.get(contactInbox.id)
    if (!profile) {
      return contactInbox
    }
    return {
      ...contactInbox,
      followsBusiness: profile.followsBusiness,
      followerCount: profile.followerCount,
    }
  })
}
