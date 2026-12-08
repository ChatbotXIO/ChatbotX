import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { adsConversionService } from "../ads-conversion/service"
import {
  type ContactInfoProvenance,
  type ContactInfoSnapshot,
  collectContactInfoChanges,
  contactInfoProvenanceFiresOccurrence,
} from "./contact-info-changes"

export type WriteContactInfoInput<TRow extends ContactInfoSnapshot> = {
  workspaceId: string
  contactId: string
  /** The phone and email before the write. */
  before: ContactInfoSnapshot
  /** Where the value came from; null for a write that sets neither column. */
  provenance: ContactInfoProvenance | null
  /** Where the write runs; `db` means the write is not yet in a transaction. */
  tx: DatabaseClient
  /** The phone and email the write is meant to leave: a write that changes neither is not a candidate. */
  intended: ContactInfoSnapshot
  /**
   * For a write inside a caller's transaction: receives the callback that
   * enqueues the new occurrences, to run once that transaction commits (the
   * pattern of the pipeline's `afterCommit`). Without it the pending redrive
   * delivers them.
   */
  afterCommit?: (callback: () => Promise<void>) => void
  /** The UPDATE of the contact row; undefined when no row matched. */
  write: (tx: DatabaseClient) => Promise<TRow | undefined>
}

/**
 * The one transaction-aware core every write of a contact's phone or email goes
 * through, so no caller can skip the `contactInfoProvided` occurrence: the write
 * and the occurrences it creates commit together, or neither does.
 *
 * - A write that sets no new phone/email, or whose provenance is not a customer's
 *   or a member's, is just the write: no transaction, no query.
 * - Called with a caller's transaction, the occurrences join it; the caller's
 *   `afterCommit` enqueues them once it commits, and the pending redrive is the
 *   net for a caller that gives none.
 * - Called without one, this opens the transaction and enqueues the new
 *   occurrences right after it commits (best effort; the redrive is the net).
 */
export async function writeContactInfo<TRow extends ContactInfoSnapshot>(
  input: WriteContactInfoInput<TRow>,
): Promise<TRow | undefined> {
  const { workspaceId, contactId, before, provenance, tx, write } = input
  if (
    !(
      provenance &&
      contactInfoProvenanceFiresOccurrence[provenance] &&
      collectContactInfoChanges(before, input.intended).length > 0
    )
  ) {
    return await write(tx)
  }

  const writeWithOccurrences = async (client: DatabaseClient) => {
    const row = await write(client)
    const pending = row
      ? await adsConversionService.recordContactInfoOccurrences(client, {
          workspaceId,
          contactId,
          changes: collectContactInfoChanges(before, row),
          provenance,
        })
      : []
    return { row, pending }
  }

  if (tx !== db) {
    const { row, pending } = await writeWithOccurrences(tx)
    input.afterCommit?.(() =>
      adsConversionService.enqueuePendingConversionEvents(pending),
    )
    return row
  }

  const { row, pending } = await db.transaction(writeWithOccurrences)
  await adsConversionService.enqueuePendingConversionEvents(pending)
  return row
}
