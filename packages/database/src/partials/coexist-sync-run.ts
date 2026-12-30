import { z } from "zod"

/**
 * Discriminates the two kinds of run `CoexistSyncRun` now carries: a
 * WhatsApp/Messenger/Instagram coexistence history import (`coexist`) or an
 * Automatic Customer Scan (`contact_scan`). Backs the `coexistRunType`
 * pgEnum in `schema/coexist-sync-run.ts` — same pattern as `channelTypes` /
 * `coexistChannels` in `@chatbotx.io/utils/channel`, kept here (rather than
 * in `packages/utils`) since only `packages/database` and
 * `@chatbotx.io/business` need it.
 */
export const coexistRunTypes = z.enum(["coexist", "contact_scan"])

export type CoexistRunType = z.infer<typeof coexistRunTypes>

/**
 * The stored `coexistRunStatus` values a scan row can actually carry
 * (`waiting` is WhatsApp-only and never set by a scan — see
 * `schema/coexist-sync-run.ts`'s `coexistRunStatus` comment), mirrored here
 * rather than imported from the schema module to avoid a
 * schema ⇄ partials import cycle (the schema module imports
 * `coexistRunTypes` from this file).
 */
export const coexistScanRunStatuses = [
  "init",
  "running",
  "succeeded",
  "failed",
  "partial",
] as const

/**
 * What a scan run is shown as. `cancelled` is derived, never stored: a cancelled
 * scan is a `partial` row whose `currentError` is the cancel sentinel
 * (`CONTACT_SCAN_ERRORS.cancelled`), so no enum value or migration is needed.
 */
export const contactScanRunStatuses = [
  ...coexistScanRunStatuses,
  "cancelled",
] as const

export type ContactScanRunStatus = (typeof contactScanRunStatuses)[number]

/**
 * View-level statuses the Contact Scan builder UI keys its copy/polling off
 * of: every status a scan run is shown as, plus `"idle"` — a
 * `ContactScanService`-only synthetic status meaning "no scan has ever been
 * requested for this inbox" (never persisted).
 */
export const contactScanViewStatuses = [
  ...contactScanRunStatuses,
  "idle",
] as const

export type ContactScanViewStatus = (typeof contactScanViewStatuses)[number]

/**
 * The phone / email discovery state of one conversation, kept between jobs.
 * `@chatbotx.io/business` derives its `ContactInfoDiscoveryState` type from it.
 */
export const contactInfoDiscoveryStateSchema = z.object({
  contentRowsSeen: z.number().int(),
  /** Sticky: once a row crossed the window (or the ceiling), it stays true. */
  pastWindow: z.boolean(),
  pagesPastWindow: z.number().int(),
  found: z.object({
    phoneNumber: z.string().optional(),
    email: z.string().optional(),
  }),
})

/**
 * `CoexistSyncRun.progressCheckpoint` of an Automatic Customer Scan: the batch
 * of conversations being read (one provider page of conversations) and the
 * run-wide request budget, so a crash, a rate-limit wait or a takeover resumes
 * exactly where the run stopped. Versioned (`v`) so a later shape can be told
 * apart. Never projected to a client.
 *
 */
export const contactScanCheckpointItemSchema = z.object({
  conversationId: z.string(),
  sourceId: z.string(),
  updatedAt: z.string(),
  /**
   * What the contact import needs, kept so a batch stored before its import
   * (a crash in between) is imported from the checkpoint, without listing the
   * page again.
   */
  contact: z
    .object({
      sourceId: z.string(),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      displayName: z.string().optional(),
      sourceUsername: z.string().optional(),
    })
    .optional(),
  /** Set by the batch's import: the contact and its contact inbox. */
  contactId: z.string().optional(),
  contactInboxId: z.string().optional(),
  done: z.boolean(),
  messageCursor: z.string().optional(),
  pagesRead: z.number().int().optional(),
  seenCursors: z.array(z.string()).optional(),
  coverageLimited: z.boolean().optional(),
  discovery: contactInfoDiscoveryStateSchema.optional(),
})

export type ContactScanCheckpointItem = z.infer<
  typeof contactScanCheckpointItemSchema
>

/**
 * An item once its conversation is done: only what identifies it stays. The
 * reading state (cursors, discovery state, the contact to import) is dropped,
 * because the whole batch is rewritten on every save and a finished item needs
 * none of it.
 */
export const finishedContactScanCheckpointItem = (
  item: ContactScanCheckpointItem,
): ContactScanCheckpointItem => ({
  conversationId: item.conversationId,
  sourceId: item.sourceId,
  updatedAt: item.updatedAt,
  done: true,
})

export const contactScanCheckpointBatchSchema = z.object({
  pageNumber: z.number().int(),
  nextCursor: z.string().nullable(),
  oldestUpdatedAt: z.string().nullable(),
  stopAll: z.boolean(),
  /** The page's contacts were imported (the batch's own write is not repeated). */
  imported: z.boolean(),
  items: z.array(contactScanCheckpointItemSchema),
})

export type ContactScanCheckpointBatch = z.infer<
  typeof contactScanCheckpointBatchSchema
>

export const contactScanCheckpointSchema = z.object({
  v: z.literal(1),
  batch: contactScanCheckpointBatchSchema.nullable(),
  /** Past-the-window provider requests made by the whole run so far. */
  discoveryRequests: z.number().int(),
})

export type ContactScanCheckpoint = z.infer<typeof contactScanCheckpointSchema>
