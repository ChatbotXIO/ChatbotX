/**
 * What a connected channel says about itself (a Facebook Page's about text, an
 * Instagram bio). Every field is optional on the network: a field that does not
 * exist, may not be read, or comes back empty is `null`.
 */
export type ChannelProfileFacts = {
  about: string | null
  address: string | null
  category: string | null
  description: string | null
  hours: string | null
  phone: string | null
  website: string | null
}

export type ChannelProfileResult =
  | { status: "ok"; facts: ChannelProfileFacts }
  // The token lacks read permission: very different from "the page has no facts".
  | { status: "noPermission" }

export const EMPTY_CHANNEL_PROFILE_FACTS: ChannelProfileFacts = {
  about: null,
  address: null,
  category: null,
  description: null,
  hours: null,
  phone: null,
  website: null,
}

/** Graph returns an empty string for an unset field; both mean "nothing". */
export const emptyToNull = (
  value: string | undefined | null,
): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}
