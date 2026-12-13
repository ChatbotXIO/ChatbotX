/**
 * Fills an empty `Contact.phoneNumber` with the contact's channel identity, for
 * contacts created before new contacts got it (WhatsApp: `+<wa_id>`).
 *
 * Run once, AFTER the code that fills the phone at contact creation is deployed.
 * Which channels qualify is the registry flag `revealsPhoneNumber`, and which
 * identifiers qualify is `resolveIdentityPhoneNumber` (`@chatbotx.io/utils`, the
 * rule creation uses): E.164-length digits, not the row's scoped user id.
 *
 * Usage:
 *   pnpm --filter @chatbotx.io/database backfill:identity-phone                 # dry run (default)
 *   pnpm --filter @chatbotx.io/database backfill:identity-phone -- --apply      # write
 *   pnpm --filter @chatbotx.io/database backfill:identity-phone -- --apply --workspace <id> --batch-size 500
 *
 * The scan is driven by the phone-identity INBOXES (oldest first), paging each
 * one by `ContactInbox_inboxId_id_idx` (`inboxId`, `id`, `LIMIT` on that key
 * alone, so a page of contacts that already have a phone costs the same as any
 * other) and joining `Contact` by primary key, the cursor advancing by the last
 * ContactInbox id of the page even when nothing in it qualifies; each page runs
 * under a `statement_timeout`, so the oldest inbox's identity wins for a contact with several
 * and no batch ever scans the whole `ContactInbox` table. Every write is one
 * short transaction (`lock_timeout`) of a guarded `UPDATE` (the shared rule below), so a phone written meanwhile wins and a re-run changes nothing more. It
 * fires no event (the phone is not customer-provided, and `contactInfoUpdated`
 * would be read as a Lead by the Triggers) and invalidates the contact cache
 * tags (`contacts:<id>`, `contacts:<workspaceId>`, `contacts`) through the
 * shared cache helper. Contacts that already have a phone are never touched.
 *
 * A phone cleared on purpose is never refilled, by this backfill and by the live
 * lazy fill alike: both use `phoneAutoFillableSql` (one SQL predicate in
 * `src/repositories/contact/phone-fill.ts`). Rows whose clear was recorded
 * (`Contact.phoneNumberClearedAt`) are excluded in the scan AND in the UPDATE.
 * A marker cannot describe clears made before it existed, so the backfill also
 * only fills a phone that is NULL (a member's clear writes `''`, so `''` is
 * skipped) and a contact with no `ContactInfoCapture` row of type phone (that
 * proves it once had a captured phone; probed through
 * `ContactInfoCapture_contact_idx` on workspaceId, contactId). The summary
 * counts each skip: `skippedCleared`, `skippedBlankPhone`, `skippedCaptured`.
 * Duplicates are removed within a page only, in both modes, so memory stays
 * bounded. Applying is still exact (the guarded UPDATE makes the row non-empty);
 * a dry run writes nothing, so its `wouldFill` is an UPPER BOUND (a contact
 * reached on two phone inboxes or pages counts once per page) and the summary
 * says so (`wouldFillIsUpperBound`).
 * Exit code 1 if a write lost to a concurrent edit (re-run it) or on a crash.
 */

import { pathToFileURL } from "node:url"
import { invalidateCacheByTags } from "@chatbotx.io/redis"
import {
  PHONE_IDENTITY_CHANNELS,
  resolveIdentityPhoneNumber,
} from "@chatbotx.io/utils/contact-identifier"
import { type SQL, sql } from "drizzle-orm"
import { type DatabaseClient, db } from "../src/client"
import { logger } from "../src/logger"
import { phoneAutoFillableSql } from "../src/repositories/contact/phone-fill"
import {
  setLocalLockTimeout,
  setLocalStatementTimeout,
} from "../src/statement-timeout"

export const DEFAULT_BATCH_SIZE = 1000
/** The write binds 3 parameters per row; PostgreSQL allows 65,535 per statement. */
export const MAX_BATCH_SIZE = 5000
const LOCK_TIMEOUT_MS = 5000
const SCAN_STATEMENT_TIMEOUT = "60s"
/** The guarded UPDATE of one batch; a lock wait counts toward it as well. */
const WRITE_STATEMENT_TIMEOUT = "60s"
const PAUSE_BETWEEN_BATCHES_MS = 150
const INVALIDATE_CHUNK = 100
const SAMPLE_SIZE = 10

export type BackfillOptions = {
  dryRun: boolean
  workspaceId?: string
  batchSize: number
  pauseMs: number
}

export type BackfillSummary = {
  inboxes: number
  inboxesDone: number
  /** Contact inbox rows of a contact with an empty phone, on a phone-identity inbox. */
  scanned: number
  filled: number
  /**
   * In a dry run: what would be written, an UPPER BOUND. A dry run writes
   * nothing, so a contact reached on two phone inboxes (or two pages) counts
   * once per page; deduping across pages would hold every contact id in memory.
   * Apply mode writes the exact number (the guarded UPDATE dedupes).
   */
  wouldFill: number
  /** True in a dry run: `wouldFill` may count a contact once per page. */
  wouldFillIsUpperBound: boolean
  /** The identity is not a phone number (a scoped user id, a voice caller id). */
  skippedNotAPhone: number
  /** The phone was cleared on purpose (`phoneNumberClearedAt` set). */
  skippedCleared: number
  /** The phone is `''`, what a member clear writes: unknown history, not filled. */
  skippedBlankPhone: number
  /** The contact has a phone `ContactInfoCapture`: it once had a phone. */
  skippedCaptured: number
  /** A second identity of a contact already in the same batch (the first wins). */
  skippedDuplicateIdentity: number
  /** Selected as empty, but a phone was written before the write: the other writer wins. */
  conflicts: number
  sample: { contactId: string; phone: string }[]
}

type CandidateRow = {
  contactInboxId: string
  contactId: string
  workspaceId: string
  channel: string
  sourceId: string
  sourceUserId: string | null
  /** The contact exists and has no phone: the only rows that qualify. */
  empty: boolean
  cleared: boolean
  blankPhone: boolean
  captured: boolean
}

type Executor = Pick<DatabaseClient, "execute" | "transaction">

export const batchValidationError = (batchSize: number): string | undefined =>
  Number.isInteger(batchSize) && batchSize > 0 && batchSize <= MAX_BATCH_SIZE
    ? undefined
    : `--batch-size must be an integer between 1 and ${MAX_BATCH_SIZE}`

/** The phone-identity inboxes, oldest first: the oldest identity of a contact wins. */
export const listInboxesSql = (workspaceId?: string): SQL => {
  const channels = sql.join(
    PHONE_IDENTITY_CHANNELS.map((channel) => sql`${channel}`),
    sql`, `,
  )
  return sql`
    SELECT id::text AS id FROM "Inbox"
    WHERE channel IN (${channels})
      ${workspaceId ? sql`AND "workspaceId" = ${workspaceId}::bigint` : sql``}
    ORDER BY "createdAt", id
  `
}

/**
 * One keyset page of one inbox. The page is cut on `ContactInbox_inboxId_id_idx`
 * alone (`LIMIT` before the `Contact` join), so a page costs the same however
 * many contacts already have a phone. Every row of the page comes back with an
 * `empty` flag: the cursor must advance past a page where nothing qualifies.
 */
export const batchSql = (props: {
  inboxId: string
  afterId: string
  limit: number
}): SQL => sql`
  SELECT ci.id::text AS "contactInboxId", ci."contactId"::text AS "contactId",
    c."workspaceId"::text AS "workspaceId", ci.channel, ci."sourceId",
    ci."sourceUserId",
    (c.id IS NOT NULL AND (c."phoneNumber" IS NULL OR c."phoneNumber" = '')) AS empty,
    (c."phoneNumberClearedAt" IS NOT NULL) AS cleared,
    (c."phoneNumber" = '') AS "blankPhone",
    (
      c.id IS NOT NULL AND (c."phoneNumber" IS NULL OR c."phoneNumber" = '')
      AND EXISTS (
        SELECT 1 FROM "ContactInfoCapture" cap
        WHERE cap."workspaceId" = c."workspaceId" AND cap."contactId" = c.id
          AND cap."infoType" = 'phone'
      )
    ) AS captured
  FROM (
    SELECT id, "contactId", channel, "sourceId", "sourceUserId"
    FROM "ContactInbox"
    WHERE "inboxId" = ${props.inboxId}::bigint
      AND id > ${props.afterId}::bigint
    ORDER BY id
    LIMIT ${props.limit}
  ) ci
  LEFT JOIN "Contact" c ON c.id = ci."contactId"
  ORDER BY ci.id
`

/** The same guarded write the live fill uses, for a batch in one statement. */
export const fillSql = (
  rows: { contactId: string; workspaceId: string; phone: string }[],
): SQL => {
  const values = sql.join(
    rows.map(
      (row) =>
        sql`(${row.contactId}::bigint, ${row.workspaceId}::bigint, ${row.phone}::text)`,
    ),
    sql`, `,
  )
  return sql`
    UPDATE "Contact" c SET "phoneNumber" = v.phone
    FROM (VALUES ${values}) AS v(id, "workspaceId", phone)
    WHERE c.id = v.id AND c."workspaceId" = v."workspaceId"
      AND ${phoneAutoFillableSql("c")}
    RETURNING c.id::text AS id, c."workspaceId"::text AS "workspaceId"
  `
}

/** One page, read in a short transaction so `statement_timeout` bounds it. */
const scanPage = async (
  database: Executor,
  props: { inboxId: string; afterId: string; limit: number },
): Promise<CandidateRow[]> =>
  await database.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, SCAN_STATEMENT_TIMEOUT)
    const { rows } = await tx.execute<CandidateRow>(batchSql(props))
    return rows
  })

/**
 * A batch write that failed (a `statement_timeout`, a `lock_timeout`, a lost
 * connection). The batch's transaction rolled back, so nothing of it is
 * written; the guarded UPDATE only fills a NULL phone, so running the backfill
 * again redoes exactly that batch.
 */
export class IdentityPhoneWriteError extends Error {
  constructor(
    position: { inboxId: string; afterId: string },
    options: { cause: unknown },
  ) {
    super(
      `identity phone backfill write failed at inbox ${position.inboxId} after contact inbox ${position.afterId}; the batch was rolled back, run the backfill again`,
      options,
    )
    this.name = "IdentityPhoneWriteError"
  }
}

const fill = async (
  database: Executor,
  rows: { contactId: string; workspaceId: string; phone: string }[],
  position: { inboxId: string; afterId: string },
): Promise<{ id: string; workspaceId: string }[]> => {
  try {
    return await database.transaction(async (tx) => {
      await setLocalLockTimeout(tx, `${LOCK_TIMEOUT_MS}ms`)
      await setLocalStatementTimeout(tx, WRITE_STATEMENT_TIMEOUT)
      const { rows: written } = await tx.execute<{
        id: string
        workspaceId: string
      }>(fillSql(rows))
      return written
    })
  } catch (error) {
    throw new IdentityPhoneWriteError(position, { cause: error })
  }
}

/** The contact cache tags `contactService.invalidate` clears, minus the global one. */
const cacheTags = (
  written: { id: string; workspaceId: string }[],
): string[] => [
  ...new Set([
    ...written.map((row) => `contacts:${row.id}`),
    ...written.map((row) => `contacts:${row.workspaceId}`),
  ]),
]

export const runIdentityPhoneBackfill = async (
  options: BackfillOptions,
  deps: {
    database?: Executor
    invalidate?: (tags: string[]) => Promise<void>
    log?: (message: string, detail?: unknown) => void
  } = {},
): Promise<BackfillSummary> => {
  const database = deps.database ?? db
  const invalidate = deps.invalidate ?? invalidateCacheByTags
  const log = deps.log ?? (() => undefined)
  const summary: BackfillSummary = {
    inboxes: 0,
    inboxesDone: 0,
    scanned: 0,
    filled: 0,
    wouldFill: 0,
    wouldFillIsUpperBound: options.dryRun,
    skippedNotAPhone: 0,
    skippedCleared: 0,
    skippedBlankPhone: 0,
    skippedCaptured: 0,
    skippedDuplicateIdentity: 0,
    conflicts: 0,
    sample: [],
  }

  const { rows: inboxes } = await database.execute<{ id: string }>(
    listInboxesSql(options.workspaceId),
  )
  summary.inboxes = inboxes.length

  for (const inbox of inboxes) {
    let afterId = "0"
    while (true) {
      const pageStartedAt = Date.now()
      const filledBefore = summary.filled
      const wouldFillBefore = summary.wouldFill
      const rows = await scanPage(database, {
        inboxId: inbox.id,
        afterId,
        limit: options.batchSize,
      })

      const toFill: {
        contactId: string
        workspaceId: string
        phone: string
      }[] = []
      // Dedupe within the page only (bounded memory, both modes). Applying
      // makes the row non-empty, so a later page never sees it again; a dry run
      // does not, hence its count is an upper bound (see `wouldFill`).
      const seen = new Set<string>()
      for (const row of rows) {
        if (!row.empty) {
          continue
        }
        summary.scanned += 1
        const phone = resolveIdentityPhoneNumber(row.channel, row)
        if (row.cleared) {
          summary.skippedCleared += 1
        } else if (row.blankPhone) {
          summary.skippedBlankPhone += 1
        } else if (row.captured) {
          summary.skippedCaptured += 1
        } else if (!phone) {
          summary.skippedNotAPhone += 1
        } else if (seen.has(row.contactId)) {
          summary.skippedDuplicateIdentity += 1
        } else {
          seen.add(row.contactId)
          toFill.push({
            contactId: row.contactId,
            workspaceId: row.workspaceId,
            phone,
          })
        }
      }
      if (summary.sample.length < SAMPLE_SIZE) {
        summary.sample.push(
          ...toFill
            .slice(0, SAMPLE_SIZE - summary.sample.length)
            .map(({ contactId, phone }) => ({ contactId, phone })),
        )
      }

      if (options.dryRun) {
        summary.wouldFill += toFill.length
      } else if (toFill.length > 0) {
        const written = await fill(database, toFill, {
          inboxId: inbox.id,
          afterId,
        })
        summary.filled += written.length
        summary.conflicts += toFill.length - written.length
        const tags = cacheTags(written)
        for (let i = 0; i < tags.length; i += INVALIDATE_CHUNK) {
          await invalidate(tags.slice(i, i + INVALIDATE_CHUNK))
        }
      }

      // One progress line per page: where it is (inbox, cursor), what it read
      // and changed, how long it took.
      log("identity phone backfill batch", {
        inboxId: inbox.id,
        inbox: `${summary.inboxesDone + 1}/${summary.inboxes}`,
        afterId,
        lastId: rows.at(-1)?.contactInboxId ?? null,
        scanned: rows.length,
        changed: options.dryRun
          ? summary.wouldFill - wouldFillBefore
          : summary.filled - filledBefore,
        dryRun: options.dryRun,
        elapsedMs: Date.now() - pageStartedAt,
      })

      if (rows.length < options.batchSize) {
        break
      }
      afterId = rows.at(-1)?.contactInboxId ?? afterId
      await new Promise((resolve) => setTimeout(resolve, options.pauseMs))
    }
    summary.inboxesDone += 1
    log("inbox done", { inboxId: inbox.id })
  }

  if (!options.dryRun && summary.filled > 0) {
    await invalidate(["contacts"])
  }
  return summary
}

/** 1 when a write lost to a concurrent edit (a re-run picks it up), else 0. */
export const exitCodeOf = (summary: BackfillSummary): number =>
  summary.conflicts > 0 ? 1 : 0

const readArg = (name: string): string | undefined => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

const main = async (): Promise<void> => {
  const batchSize = Number(readArg("--batch-size") ?? DEFAULT_BATCH_SIZE)
  const invalid = batchValidationError(batchSize)
  if (invalid) {
    throw new Error(invalid)
  }
  const dryRun = !process.argv.includes("--apply")
  const summary = await runIdentityPhoneBackfill(
    {
      dryRun,
      workspaceId: readArg("--workspace"),
      batchSize,
      pauseMs: PAUSE_BETWEEN_BATCHES_MS,
    },
    { log: (message, detail) => logger.info(detail ?? {}, message) },
  )
  if (dryRun) {
    console.log(
      "dry run: wouldFill is an upper bound (a contact reached on two phone inboxes or pages counts once per page); --apply writes the exact number",
    )
  }
  console.log(
    JSON.stringify({ mode: dryRun ? "dry-run" : "apply", ...summary }),
  )
  process.exit(exitCodeOf(summary))
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error("Identity phone backfill failed:", error)
    process.exit(1)
  })
}
