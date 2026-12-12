import type { StatementTimeout } from "@chatbotx.io/database/client"
import {
  createMessageRepository,
  findFirstCustomerMessageScanWindowEnd,
  listFirstCustomerMessageCandidates,
} from "@chatbotx.io/database/repositories"
import type { conversationService } from "./service"

/**
 * One step of the `firstCustomerMessageAt` backfill (why it exists and who it
 * covers: the job JSDoc in `packages/worker-config/src/queues/low/index.ts`).
 *
 * A candidate is every conversation created before `runStart` (the moment the
 * run began; later ones belong to the live writers), whatever its marker. The
 * walk is a keyset on the primary key cut into scan windows of `scanWindowRows`
 * ids: each statement reads at most one window (an index-only `OFFSET` walk of
 * the GLOBAL primary key finds its end, then the candidate query runs inside
 * it), so a stretch of the table with no candidate costs one bounded scan. A
 * step takes windows until it holds `limit` candidates, reaches the end of the
 * run, or has taken `maxWindows`. `lastConversationId` is where the next step
 * starts: the last candidate when the batch filled, else the end of the last
 * window; `done` ends the run. Every statement of the step (the walk, the
 * registry and floor reads, the message reads and the write) runs under
 * `statementTimeout`; a cancelled one throws, so the job fails and is retried
 * (never skipped).
 *
 * The candidates of every workspace are read TOGETHER: ids are time-ordered, so
 * a step spans many workspaces, and discovery, floors and messages are batched
 * across them (see `findEarliestContactMessages`). The earliest contact message
 * travels as exact UTC microsecond text to ONE transaction that writes the
 * whole step with the min-merge (stored NULL or later; a conversation with no
 * contact message stays NULL). `changedCount` counts the rows actually written,
 * so a row a live writer set earlier meanwhile, or a retried step, changes
 * nothing. Nothing is written unless every database was read.
 */
export async function backfillFirstCustomerMessageBatch(
  conversations: Pick<
    typeof conversationService,
    "setFirstCustomerMessageIfEarlier"
  >,
  props: {
    afterConversationId: string | null
    runStart: Date
    /** Candidates per step. */
    limit: number
    /** Primary-key rows one statement may scan. */
    scanWindowRows: number
    /** Windows one step may take before it returns. */
    maxWindows: number
    /** Timeout of every statement of the step's database reads and writes. */
    statementTimeout: StatementTimeout
  },
): Promise<{
  candidateCount: number
  changedCount: number
  windowCount: number
  lastConversationId: string | null
  done: boolean
  /** Distinct workspaces among the candidates. */
  workspaceCount: number
}> {
  const { runStart, limit, scanWindowRows, maxWindows, statementTimeout } =
    props
  const candidates: Awaited<
    ReturnType<typeof listFirstCustomerMessageCandidates>
  > = []
  let position = props.afterConversationId
  let windowCount = 0
  let done = false
  while (!done && candidates.length < limit && windowCount < maxWindows) {
    const windowEnd = await findFirstCustomerMessageScanWindowEnd({
      afterConversationId: position,
      runStart,
      windowRows: scanWindowRows,
      statementTimeout,
    })
    windowCount += 1
    const found = await listFirstCustomerMessageCandidates({
      afterConversationId: position,
      runStart,
      limit: limit - candidates.length,
      upToConversationId: windowEnd,
      statementTimeout,
    })
    candidates.push(...found)
    // The run ends only when the window reached the end AND the batch did not
    // stop early inside it on a full `limit`.
    done = windowEnd === null && candidates.length < limit
    // A full batch stops inside the window: resume after its last candidate.
    position =
      candidates.length >= limit
        ? (candidates.at(-1)?.id ?? position)
        : (windowEnd ?? position)
  }

  const workspaces = [
    ...Map.groupBy(candidates, (candidate) => candidate.workspaceId),
  ].map(([workspaceId, rows]) => ({
    workspaceId,
    conversationIds: rows.map((row) => row.id),
  }))
  const repository = await createMessageRepository()
  const messages = await repository.findEarliestContactMessages({
    statementTimeout,
    workspaces,
  })
  const changedCount = await conversations.setFirstCustomerMessageIfEarlier({
    rows: messages.map(({ conversationId, createdAtText, workspaceId }) => ({
      conversationId,
      firstCustomerMessageAt: createdAtText,
      workspaceId,
    })),
    statementTimeout,
  })
  return {
    candidateCount: candidates.length,
    changedCount,
    windowCount,
    lastConversationId: position,
    done,
    workspaceCount: workspaces.length,
  }
}
