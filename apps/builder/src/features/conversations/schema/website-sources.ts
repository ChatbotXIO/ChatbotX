import { contactActivityTextReferenceTypes } from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import z from "zod"

export const WEBSITE_SOURCES_DEFAULT_LIMIT = 50
export const WEBSITE_SOURCES_MAX_LIMIT = 100
/** A stored page is at most 400 bytes, so a longer prefix cannot match anything. */
export const WEBSITE_SOURCES_MAX_SEARCH_LENGTH = 400

export const listWebsiteSourcesRequest = z.object({
  referenceType: contactActivityTextReferenceTypes.describe(
    "`webPage` lists pages (`https://host/path`), `webParam` lists campaign parameters (`utm_source=value`).",
  ),
  search: z
    .string()
    .max(WEBSITE_SOURCES_MAX_SEARCH_LENGTH)
    .optional()
    .describe(
      "Only values that START with this text. Surrounding spaces, and the case of the scheme and the host, do not matter, and the scheme is optional (`shop.example.com/pricing` finds `https://shop.example.com/pricing`); the path is matched exactly as stored, upper and lower case. A host typed in Unicode (`bücher.de/x`) matches once it is complete, that is followed by `/`; otherwise type its `xn--` form. For a parameter the name before `=` is case-insensitive and the value exact. `%`, `_` and `\\` match themselves.",
    ),
  cursor: z
    .string()
    .optional()
    .describe(
      "Opaque cursor from a previous response's `nextCursor`. Omit for the first page.",
    ),
  perPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(WEBSITE_SOURCES_MAX_LIMIT)
    .nullish()
    .describe(
      `Values per page (default ${WEBSITE_SOURCES_DEFAULT_LIMIT}, max ${WEBSITE_SOURCES_MAX_LIMIT}).`,
    ),
})

/** The builder's twin of the public request: the workspace is part of the input instead of the token. */
export const listWebsiteSourcesPrivateRequest =
  listWebsiteSourcesRequest.extend({ workspaceId: zodBigintIdAsString() })

export const listWebsiteSourcesResponse = z.object({
  data: z
    .array(
      z.object({
        id: z
          .string()
          .describe(
            "Id of the value. It is the value of a `visitedWebPage`, `visitedWebParam`, `originatedFromWebPage` or `originatedFromWebParam` contact filter condition.",
          ),
        referenceType: contactActivityTextReferenceTypes.describe(
          "`webPage` or `webParam`.",
        ),
        value: z
          .string()
          .describe(
            "The page or parameter text. Pass it in `websiteUrls` (a page) or `websiteParams` (a `name=value` parameter) of `conversations.list`.",
          ),
      }),
    )
    .describe("Values in id order (oldest recorded first)."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass as `cursor` for the next page; null on the last page."),
})
export type ListWebsiteSourcesResponse = z.infer<
  typeof listWebsiteSourcesResponse
>
