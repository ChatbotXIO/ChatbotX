import {
  type ChannelProfileResult,
  emptyToNull,
} from "@chatbotx.io/utils/channel-profile"
import { isGraphReadPermissionError } from "@chatbotx.io/utils/graph-error"
import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { mapToChannelError } from "../lib/error-mapper"
import { facebookGraphClient } from "../lib/http-client"

const PROFILE_FIELDS = [
  "about",
  "category",
  "description",
  "website",
  "single_line_address",
  "hours",
]
/** Needs Page Public Content Access, which the app may not hold: dropped on a retry if refused. */
const PHONE_FIELD = "phone"

/** `hours` is a flat map such as `{ mon_1_open: "09:00", mon_1_close: "17:00" }`. */
const pageProfileSchema = z.object({
  about: z.string().optional(),
  category: z.string().optional(),
  description: z.string().optional(),
  hours: z.record(z.string(), z.string()).optional(),
  phone: z.string().optional(),
  single_line_address: z.string().optional(),
  website: z.string().optional(),
})

const formatHours = (hours: Record<string, string> | undefined) =>
  emptyToNull(
    Object.entries(hours ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join(", "),
  )

/**
 * The facts a Facebook Page publishes about itself:
 * `GET /{page-id}?fields=...` with the Page token in the Authorization header.
 * A permission error is `noPermission`; a temporary error or rate limit throws
 * the mapped `ChannelError` so the job retries.
 * Docs: https://developers.facebook.com/docs/graph-api/reference/page/
 */
export const getFacebookPageProfile = async (props: {
  accessToken: string
  pageId: string
  version?: string
}): Promise<ChannelProfileResult> => {
  const { accessToken, pageId, version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/${pageId}`

  const read = (fields: string[]) =>
    rescue(endpoint, () =>
      facebookGraphClient.get<unknown>(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
        searchParams: { fields: fields.join(",") },
      }),
    )

  try {
    const raw = await read([...PROFILE_FIELDS, PHONE_FIELD]).catch(
      (error: unknown) => {
        if (!isGraphReadPermissionError(mapToChannelError(error))) {
          throw error
        }
        return read(PROFILE_FIELDS)
      },
    )
    const page = pageProfileSchema.parse(raw)
    return {
      facts: {
        about: emptyToNull(page.about),
        address: emptyToNull(page.single_line_address),
        category: emptyToNull(page.category),
        description: emptyToNull(page.description),
        hours: formatHours(page.hours),
        phone: emptyToNull(page.phone),
        website: emptyToNull(page.website),
      },
      status: "ok",
    }
  } catch (error) {
    const mapped = mapToChannelError(error)
    if (isGraphReadPermissionError(mapped)) {
      return { status: "noPermission" }
    }
    throw mapped
  }
}
