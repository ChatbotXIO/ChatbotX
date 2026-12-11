import { metaCapiEventRepository } from "@chatbotx.io/database/repositories"
import { conversationService } from "../conversation/service"
import {
  describeMetaEventActions,
  NO_EVENT_ACTIONS,
} from "../meta-conversions/retry"
import { parseConversionPublicId } from "./event-sources"
import { metaCapiEventPublicId } from "./history-row"
import type {
  ConversionEventDetail,
  ConversionEventItem,
  ConversionEventRecord,
} from "./schema"

/** Most copies a detail lists: a resend takes a number, so a pathological event could have thousands. */
const MAX_LISTED_RESENDS = 20

/**
 * The detail of one event: its list item plus the order lines, the stable failure
 * code, the import row, the copies a resend made and the two actions' availability.
 * Only a Meta Conversions API event (`mc_…`) has resends and actions.
 */
export async function toConversionEventDetail(
  workspaceId: string,
  item: ConversionEventItem,
  record: ConversionEventRecord,
): Promise<ConversionEventDetail> {
  const { contactId } = item.customer
  const parsed = parseConversionPublicId(record.id)
  const metaRawId = parsed?.prefix === "mc" ? parsed.rawId : null
  const [conversation, resendIds, actions] = await Promise.all([
    contactId
      ? conversationService.findByContactWithInboxes({
          contactId,
          workspaceId,
          includeReviews: true,
        })
      : undefined,
    metaRawId
      ? metaCapiEventRepository.listResendIds({
          workspaceId,
          id: metaRawId,
          limit: MAX_LISTED_RESENDS,
        })
      : [],
    metaRawId
      ? describeMetaEventActions({ workspaceId, id: metaRawId })
      : NO_EVENT_ACTIONS,
  ])

  return {
    ...item,
    products: record.products ?? [],
    // Never the stored provider text (a Graph message can echo identifiers):
    // the stable failure code, null when the event did not fail.
    errorCode: item.failure?.code ?? null,
    importRow: record.importRow,
    createdAt: record.createdAt,
    conversationId: conversation?.id ?? null,
    resentAs: resendIds.map(metaCapiEventPublicId),
    actions,
  }
}
