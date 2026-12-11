import {
  createMessageRepository,
  filterConversationsNeedingFirstCustomerMessage,
  listConversationsCreatedBefore,
} from "@chatbotx.io/database/repositories"
import { withBlockedOwnerGuard } from "../workspace-lifecycle/with-blocked-owner-guard"

type BackfillDeps = {
  bulkAdvanceActivityAndAiContextMarker(props: {
    workspaceId: string
    rows: Array<{
      conversationId: string
      newestMessageAt: Date | null
      aiMarkerMessageId: string | null
      firstCustomerMessageAt: Date | null
    }>
  }): Promise<void>
}

/**
 * One batch of the `firstCustomerMessageAt` backfill: the next conversations
 * of every workspace after `afterConversationId` that were created before
 * `cutoff` (the marker is not consulted, so a value stamped too late by a
 * live writer is corrected too). The batch is grouped by workspace; each
 * group runs behind the blocked-owner guard (a frozen workspace is skipped,
 * reported in `skippedWorkspaceIds`, and the run goes on), reads its
 * conversations' earliest contact message from the message databases in one
 * call, and writes the markers with the backwards-only rule the live writers
 * use (`LEAST`), so a retried batch or one racing a live message converges
 * on the true earliest. `lastConversationId` is where the next batch starts
 * (`null` when nothing was left); `conversationCount < limit` ends the run.
 * Only a conversation whose marker is unknown or later than its true
 * earliest message is written (`changedCount`): a row that is already correct
 * is read but never rewritten, so a repeated run changes nothing.
 */
export async function backfillFirstCustomerMessageBatch(
  conversations: BackfillDeps,
  props: {
    afterConversationId: string | null
    cutoff: Date
    limit: number
  },
): Promise<{
  conversationCount: number
  changedCount: number
  lastConversationId: string | null
  skippedWorkspaceIds: string[]
}> {
  const rows = await listConversationsCreatedBefore(props)
  const idsByWorkspace = new Map<string, string[]>()
  for (const { id, workspaceId } of rows) {
    idsByWorkspace.set(workspaceId, [
      ...(idsByWorkspace.get(workspaceId) ?? []),
      id,
    ])
  }
  const skippedWorkspaceIds: string[] = []
  let changedCount = 0
  if (idsByWorkspace.size > 0) {
    const repository = await createMessageRepository()
    for (const [workspaceId, conversationIds] of idsByWorkspace) {
      const processed = await withBlockedOwnerGuard(workspaceId, async () => {
        const earliest = await repository.findEarliestContactMessages({
          workspaceId,
          conversationIds,
        })
        const stale = await filterConversationsNeedingFirstCustomerMessage({
          workspaceId,
          rows: earliest,
        })
        changedCount += stale.length
        await conversations.bulkAdvanceActivityAndAiContextMarker({
          workspaceId,
          rows: stale.map(({ conversationId, createdAt }) => ({
            conversationId,
            newestMessageAt: null,
            aiMarkerMessageId: null,
            firstCustomerMessageAt: createdAt,
          })),
        })
        return true
      })
      if (!processed) {
        skippedWorkspaceIds.push(workspaceId)
      }
    }
  }
  return {
    conversationCount: rows.length,
    changedCount,
    lastConversationId: rows.at(-1)?.id ?? null,
    skippedWorkspaceIds,
  }
}
