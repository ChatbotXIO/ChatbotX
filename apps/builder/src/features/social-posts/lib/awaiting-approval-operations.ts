import { socialPostApprovalService } from "@chatbotx.io/business"
import {
  decodeAwaitingApprovalCursor,
  encodeAwaitingApprovalCursor,
} from "@chatbotx.io/utils/social-post"
import type { z } from "zod"
import type { listAwaitingApprovalRequest } from "../schema"

/**
 * The posts that wait for a person, for the public and the private procedure
 * alike. The cursor travels as one opaque string (see
 * `encodeAwaitingApprovalCursor`); the request schema already refused one that
 * does not decode.
 */
export const awaitingApprovalOperations = {
  list: async (
    workspaceId: string,
    input: z.output<typeof listAwaitingApprovalRequest>,
  ) => {
    const { cursor, ...rest } = input
    const page = await socialPostApprovalService.listAwaiting({
      ...rest,
      cursor: cursor
        ? (decodeAwaitingApprovalCursor(cursor) ?? undefined)
        : undefined,
      workspaceId,
    })
    return {
      items: page.items,
      nextCursor: page.nextCursor
        ? encodeAwaitingApprovalCursor(
            page.nextCursor.approvalSlotAt,
            page.nextCursor.id,
          )
        : undefined,
    }
  },
}
