import { createReadStream } from "node:fs"
import { mkdtemp, open, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import {
  adsLeadExportRepository,
  type ClaimedExport,
  type ExportLeadRow,
} from "@chatbotx.io/database/repositories/ads-lead"
import { uploader } from "@chatbotx.io/filesystem"
import { createId } from "@chatbotx.io/utils"
import { toCsvRow, UTF8_BOM } from "@chatbotx.io/utils/csv"
import { logger } from "../logger"
import { LEAD_EXPORT_TTL_HOURS, parseLeadFilters } from "./export"

// Node-only (files, streams): imported by the worker alone, never from the package index or
// from anything the builder's router reaches.

const PAGE_SIZE = 500
const FIXED_HEADERS = [
  "leadId",
  "status",
  "value",
  "currency",
  "state",
  "source",
  "network",
  "formId",
  "formName",
  "adId",
  "adName",
  "campaignId",
  "campaignName",
  "contactId",
  "submittedAt",
  "receivedAt",
  "isTest",
] as const
const ANSWER_VALUE_SEPARATOR = "; "
const KEY_SEPARATOR = "\u0000"

type AnswerColumn = { formId: string; formName: string | null; label: string }

const toFixedCells = (row: ExportLeadRow) => [
  row.id,
  row.status,
  row.value,
  row.currency,
  row.state,
  row.source,
  row.network,
  row.formId,
  row.formName,
  row.adId,
  row.adName,
  row.campaignId,
  row.campaignName,
  row.contactId,
  row.submittedAt ? new Date(row.submittedAt).toISOString() : null,
  row.receivedAt ? new Date(row.receivedAt).toISOString() : null,
  row.isTest ? "true" : "false",
]

const answerKey = (formId: string | null, label: string) =>
  `${formId ?? ""}${KEY_SEPARATOR}${label}`

/** Labels that two forms share get the form's name after them; the rest keep the label alone. */
const answerHeaders = (columns: Map<string, AnswerColumn>) => {
  const labelCounts = new Map<string, number>()
  for (const column of columns.values()) {
    labelCounts.set(column.label, (labelCounts.get(column.label) ?? 0) + 1)
  }
  return new Map(
    [...columns].map(([key, column]) => [
      key,
      (labelCounts.get(column.label) ?? 0) > 1
        ? `${column.label} (${column.formName ?? column.formId})`
        : column.label,
    ]),
  )
}

type Attempt = { claimed: ClaimedExport; spoolPath: string; csvPath: string }

/**
 * Pass 1: reads the leads of the filter by id into a spool file and collects the answer
 * columns. Headers and rows then both come from the spool, so they always agree. Heartbeats the
 * export on every page and stops (false) when the attempt was taken over or invalidated.
 */
const writeSpool = async (
  attempt: Attempt,
): Promise<{ columns: Map<string, AnswerColumn>; ok: boolean }> => {
  const { claimed, spoolPath } = attempt
  const filters = parseLeadFilters(claimed.filterShape)
  const columns = new Map<string, AnswerColumn>()
  const spool = await open(spoolPath, "w")
  try {
    let afterId: string | null = null
    for (;;) {
      if (
        !(await adsLeadExportRepository.heartbeat({
          id: claimed.id,
          attemptKey: claimed.attemptKey,
        }))
      ) {
        return { columns, ok: false }
      }
      const rows = await adsLeadExportRepository.listLeadRows({
        workspaceId: claimed.workspaceId,
        filters,
        snapshotAt: claimed.snapshotAt,
        afterId,
        limit: PAGE_SIZE,
      })
      let chunk = ""
      for (const row of rows) {
        for (const answer of row.answers ?? []) {
          const key = answerKey(row.formId, answer.name)
          if (!columns.has(key)) {
            columns.set(key, {
              formId: row.formId ?? "",
              formName: row.formName,
              label: answer.name,
            })
          }
        }
        chunk += `${JSON.stringify(row)}\n`
      }
      await spool.write(chunk)
      const last = rows.at(-1)
      if (!last || rows.length < PAGE_SIZE) {
        return { columns, ok: true }
      }
      afterId = last.id
    }
  } finally {
    await spool.close()
  }
}

/** Pass 2: the CSV, every header and cell through the shared formula guard. Returns the number of lead rows. */
const writeCsv = async (
  attempt: Attempt,
  columns: Map<string, AnswerColumn>,
): Promise<number> => {
  const headers = answerHeaders(columns)
  const keys = [...columns.keys()]
  const csv = await open(attempt.csvPath, "w")
  let rowCount = 0
  try {
    await csv.write(
      UTF8_BOM +
        toCsvRow([...FIXED_HEADERS, ...keys.map((key) => headers.get(key))]),
    )
    const lines = createInterface({
      input: createReadStream(attempt.spoolPath, { encoding: "utf8" }),
      crlfDelay: Number.POSITIVE_INFINITY,
    })
    let buffer = ""
    for await (const line of lines) {
      const row = JSON.parse(line) as ExportLeadRow
      const answers = new Map(
        (row.answers ?? []).map((answer) => [
          answerKey(row.formId, answer.name),
          answer.values.join(ANSWER_VALUE_SEPARATOR),
        ]),
      )
      buffer += toCsvRow([
        ...toFixedCells(row),
        ...keys.map((key) => answers.get(key)),
      ])
      rowCount++
      if (buffer.length > 1_000_000) {
        await csv.write(buffer)
        buffer = ""
      }
    }
    await csv.write(buffer)
  } finally {
    await csv.close()
  }
  return rowCount
}

const deleteQuietly = async (key: string | null) => {
  if (!key) {
    return
  }
  await uploader.deleteObject(key).catch((err: unknown) => {
    logger.warn({ err, key }, "ads lead export object could not be deleted")
  })
}

const runAttempt = async (claimed: ClaimedExport): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "ads-lead-export-"))
  const attempt: Attempt = {
    claimed,
    spoolPath: join(directory, "spool.ndjson"),
    csvPath: join(directory, "leads.csv"),
  }
  try {
    const { columns, ok } = await writeSpool(attempt)
    if (!ok) {
      // Taken over or invalidated: this attempt writes nothing.
      return
    }
    const rowCount = await writeCsv(attempt, columns)
    const { size } = await stat(attempt.csvPath)
    await uploader.putObject(
      claimed.attemptKey,
      createReadStream(attempt.csvPath),
      {
        ACL: "private",
        ContentLength: size,
        ContentType: "text/csv; charset=utf-8",
      },
    )
    const isPublished = await adsLeadExportRepository.publish({
      id: claimed.id,
      attemptKey: claimed.attemptKey,
      rowCount,
      expiresInHours: LEAD_EXPORT_TTL_HOURS,
    })
    if (!isPublished) {
      // Invalidated (an erasure) or taken over while the file was being written.
      await deleteQuietly(claimed.attemptKey)
    }
  } catch (err) {
    logger.error({ err, exportId: claimed.id }, "ads lead export failed")
    await adsLeadExportRepository.fail({
      id: claimed.id,
      attemptKey: claimed.attemptKey,
      reason: "unexpected",
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * One scheduled run: writes the exports that wait, one after the other, until none is left or
 * the time budget is spent (an export that has started runs to its end). Every attempt records
 * its own object key before it uploads, so a takeover deletes the old attempt's object and an
 * abandoned object is always found by the cleanup.
 */
export const runAdsLeadExports = async (budget: {
  maxMilliseconds: number
  now?: () => number
}): Promise<{ written: number }> => {
  const now = budget.now ?? Date.now
  const deadline = now() + budget.maxMilliseconds
  let written = 0
  while (now() < deadline) {
    const claimed = await adsLeadExportRepository.claimNext(createId())
    if (!claimed) {
      break
    }
    if (claimed.previousKey) {
      // The old attempt's object is deleted before this attempt writes; when it cannot be,
      // the old key goes back on the row so the object is never forgotten.
      try {
        await uploader.deleteObject(claimed.previousKey)
      } catch (err) {
        logger.warn(
          { err, exportId: claimed.id },
          "ads lead export takeover could not delete the old object",
        )
        await adsLeadExportRepository.releaseClaim({
          id: claimed.id,
          attemptKey: claimed.attemptKey,
          previousKey: claimed.previousKey,
        })
        break
      }
    }
    await runAttempt(claimed)
    written++
  }
  return { written }
}
