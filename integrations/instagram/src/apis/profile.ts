import type { ChannelError } from "@chatbotx.io/sdk"
import {
  type ChannelProfileResult,
  EMPTY_CHANNEL_PROFILE_FACTS,
  emptyToNull,
} from "@chatbotx.io/utils/channel-profile"
import { isGraphReadPermissionError } from "@chatbotx.io/utils/graph-error"
import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { isUnsupportedFieldError, rescue } from "../exception"
import { mapToChannelError } from "../lib/error-mapper"
import { instagramBusinessClient } from "../lib/http-client"

const profileSchema = z.object({
  biography: z.string().optional(),
  website: z.string().optional(),
})

/** The `fields` both Instagram profile reads ask for. */
export const PROFILE_FIELDS = "biography,website"

/** The facts an answer of the profile read holds: the bio and the website. */
export const profileFromAnswer = (raw: unknown): ChannelProfileResult => {
  const profile = profileSchema.parse(raw)
  return {
    facts: {
      ...EMPTY_CHANNEL_PROFILE_FACTS,
      about: emptyToNull(profile.biography),
      website: emptyToNull(profile.website),
    },
    status: "ok",
  }
}

/**
 * What a failed profile read means: no permission, "no facts" when the answer
 * says a field is not available; any other error is thrown, so a temporary
 * error or rate limit retries the job.
 */
export const profileFromFailure = (
  mapped: ChannelError,
): ChannelProfileResult => {
  if (isUnsupportedFieldError(mapped)) {
    return { facts: EMPTY_CHANNEL_PROFILE_FACTS, status: "ok" }
  }
  if (isGraphReadPermissionError(mapped)) {
    return { status: "noPermission" }
  }
  throw mapped
}

/**
 * The bio and website of the Instagram professional account behind an
 * Instagram Login token: `GET graph.instagram.com/me?fields=biography,website`.
 * A permission error is `noPermission`; an answer that says a field is not
 * available is "no facts" (every field `null`); a temporary error or rate limit
 * throws the mapped `ChannelError` so the job retries.
 * Docs: https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user
 */
export const getInstagramProfile = async (props: {
  accessToken: string
  version?: string
}): Promise<ChannelProfileResult> => {
  const { accessToken, version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/me`

  try {
    const raw = await rescue(endpoint, () =>
      instagramBusinessClient.get<unknown>(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
        searchParams: { fields: PROFILE_FIELDS },
      }),
    )
    return profileFromAnswer(raw)
  } catch (error) {
    return profileFromFailure(mapToChannelError(error))
  }
}
