import { metaCapiEventRepository } from "@chatbotx.io/database/repositories"
import { conversationService } from "../conversation/service"
import {
  describeMetaEventActions,
  NO_EVENT_ACTIONS,
} from "../meta-conversions/retry"
import { parseConversionPublicId } from "./event-sources"
import { metaCapiEventPublicId } from "./history-row"
import { describeGoogleEventActions } from "./retry-event"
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
 * Only a Meta Conversions API event (`mc_…`) has resends; a failed Google Ads
 * conversion (`ga_…`) can be retried too.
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
    actionsOf(workspaceId, parsed, metaRawId),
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

/** The two actions of an event: Meta's own rules, Google's Retry, none for the other stores. */
function actionsOf(
  workspaceId: string,
  parsed: ReturnType<typeof parseConversionPublicId>,
  metaRawId: string | null,
) {
  if (metaRawId) {
    return describeMetaEventActions({ workspaceId, id: metaRawId })
  }
  if (parsed?.prefix === "ga") {
    return describeGoogleEventActions({
      workspaceId,
      id: `ga_${parsed.rawId}`,
    })
  }
  return NO_EVENT_ACTIONS
}
