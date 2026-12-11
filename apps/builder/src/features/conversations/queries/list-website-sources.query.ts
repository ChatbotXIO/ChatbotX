import { contactActivityTextReferenceService } from "@chatbotx.io/business"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import z from "zod"
import { decodeCursor, encodeCursor } from "@/lib/pagination"
import { invalidCursorException } from "@/lib/pagination/cursor-validation"
import {
  type ListWebsiteSourcesResponse,
  type listWebsiteSourcesRequest,
  WEBSITE_SOURCES_DEFAULT_LIMIT,
  WEBSITE_SOURCES_MAX_LIMIT,
} from "../schema/website-sources"

const websiteSourceCursorSchema = z.object({ id: zodBigintIdAsString() })

type ListWebsiteSourcesInput = z.infer<typeof listWebsiteSourcesRequest> & {
  workspaceId: string
}

/**
 * One page of the pages or campaign parameters visitors came through, in id
 * order. Shared by the public and the private procedure; the workspace is
 * the caller's own and the dictionary is read only, never written.
 */
export const listWebsiteSources = async (
  input: ListWebsiteSourcesInput,
): Promise<ListWebsiteSourcesResponse> => {
  const limit = Math.min(
    input.perPage ?? WEBSITE_SOURCES_DEFAULT_LIMIT,
    WEBSITE_SOURCES_MAX_LIMIT,
  )
  const cursor = input.cursor
    ? decodeCursor(input.cursor, websiteSourceCursorSchema)
    : null
  if (input.cursor && !cursor) {
    throw invalidCursorException()
  }

  const rows = await contactActivityTextReferenceService.list({
    workspaceId: input.workspaceId,
    referenceType: input.referenceType,
    search: input.search,
    afterId: cursor?.id,
    limit: limit + 1,
  })
  const page = rows.slice(0, limit)
  const last = page.at(-1)

  return {
    data: page,
    nextCursor:
      rows.length > limit && last ? encodeCursor({ id: last.id }) : null,
  }
}
