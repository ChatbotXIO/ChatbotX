import {
  contactReferralEventService,
  customFieldService,
  tagService,
  workspaceService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import { normalizeStoredTimezone } from "@chatbotx.io/business/contact-locale"
import { maskContactInboxIdentifiers } from "@chatbotx.io/business/contact-utils"
import {
  type CustomFieldType,
  fileStatuses,
} from "@chatbotx.io/database/partials"
import {
  buildContactListWhere,
  type ContactExportRelations,
  type ContactExportRow,
  contactRepository,
  fileRepository,
} from "@chatbotx.io/database/repositories"
import { chunkById } from "@chatbotx.io/database/utils"
import { createUpload } from "@chatbotx.io/filesystem/node-upload"
import { toUploadWriter } from "@chatbotx.io/filesystem/upload-writer"
import { SOURCE_USER_ID_EXPORT_HEADER } from "@chatbotx.io/imports/modules/contacts"
import { type CsvCell, toCsvRow, UTF8_BOM } from "@chatbotx.io/utils/csv"
import { formatCustomFieldValueInTimeZone } from "@chatbotx.io/utils/datetime"
import {
  type JobExportContacts,
  loopableItemsCount,
} from "@chatbotx.io/worker-config"
import { stripContactPIIFields } from "@chatbotx.io/worker-config/contact-pii"
import { runJobWithAuditContext } from "../../lib/run-job-with-audit-context"

type ExportData = JobExportContacts["data"]

// Field-key prefixes used by the builder when it sends the selected columns.
const contactFieldPrefix = "sys:"
const customFieldPrefix = "cus:"
const tagPrefix = "tag:"

// Virtual contact column backed by the first ContactInbox.sourceId (the
// platform-native id: WhatsApp wa_id, Messenger PSID, …). It is not a column on
// the Contact row, so resolveContactValue reads it from the contactInboxes relation.
const contactIdField = "contactId"

// Virtual contact column backed by the first contactInboxes row that carries a
// non-null sourceUserId (channel-agnostic today; only whatsapp populates it —
// see `resolveSourceUserId`). Not a column on the Contact row.
const sourceUserIdField = "sourceUserId"

// Virtual contact column listing every ad the contact came from (the same list
// as the `{{ad_ids}}` system field). It lives in the ContactReferralEvent log,
// not on the Contact row, so it is loaded per page and only when selected.
const adIdsField = "adIds"

// Human-readable headers for built-in contact columns.
const headerNames: Record<string, string> = {
  contactId: "Contact ID",
  firstName: "First Name",
  lastName: "Last Name",
  fullName: "Full Name",
  email: "Email",
  phoneNumber: "Phone Number",
  gender: "Gender",
  source: "Source",
  lastReadAt: "Last Read At",
  blockedAt: "Blocked At",
  sourceUserId: SOURCE_USER_ID_EXPORT_HEADER,
  adIds: "Ad IDs",
}

export type SelectedField =
  | { type: "contact"; value: string; header: string }
  | {
      type: "custom"
      value: string
      header: string
      customFieldType?: CustomFieldType
    }
  | { type: "tag"; value: string; header: string }

type ContactRow = {
  [key: string]: unknown
  contactCustomFields?: ContactExportRow["contactCustomFields"]
  tags?: ContactExportRow["tags"]
  contactInboxes?: ContactExportRow["contactInboxes"]
  /** Set by `withAdIds` when the Ad IDs column is selected. */
  adIds?: string[]
}

// ── CSV serialization ─────────────────────────────────────────────────────────

// Resolves the export's WhatsApp User ID column: the first contactInboxes row
// that actually carries a sourceUserId — not blindly the earliest inbox
// connection, since a multi-inbox contact's earliest row may belong to a
// different channel that never populates it.
const resolveSourceUserId = (contact: ContactRow): CsvCell =>
  contact.contactInboxes?.find((inbox) => inbox.sourceUserId)?.sourceUserId

/** Resolves the raw value of one built-in contact column. */
const resolveContactValue = (contact: ContactRow, column: string): CsvCell => {
  switch (column) {
    // Not stored on the Contact row — it is the platform-native sourceId of
    // the contact's first (earliest) inbox connection.
    case contactIdField:
      return contact.contactInboxes?.[0]?.sourceId
    case sourceUserIdField:
      return resolveSourceUserId(contact)
    case adIdsField:
      return contact.adIds?.join(", ")
    default: {
      const value = contact[column]
      if (value instanceof Date) {
        return value.toISOString()
      }
      return value === null || value === undefined ? "" : String(value)
    }
  }
}

/** Resolves the raw value of one selected field of one contact. */
const resolveCellValue = (
  contact: ContactRow,
  field: SelectedField,
  timezone: string,
): CsvCell => {
  if (field.type === "contact") {
    return resolveContactValue(contact, field.value)
  }

  if (field.type === "custom") {
    const value = contact.contactCustomFields?.find(
      (cf) => cf.customFieldId === field.value,
    )?.value
    return value
      ? formatCustomFieldValueInTimeZone(
          field.customFieldType ?? "shortText",
          value,
          timezone,
        )
      : ""
  }

  return contact.tags?.some((tag) => tag.id === field.value) ? "Yes" : "No"
}

/** Builds the CSV body for a page of contacts (one row per contact). */
export const buildCsvChunk = (
  contacts: ContactRow[],
  selectedFields: SelectedField[],
  timezone = "UTC",
): string =>
  contacts
    .map((contact) =>
      toCsvRow(
        selectedFields.map((field) =>
          resolveCellValue(contact, field, timezone),
        ),
      ),
    )
    .join("")

/** Builds the CSV header row from the selected fields. */
export const buildHeaderLine = (selectedFields: SelectedField[]): string =>
  toCsvRow(selectedFields.map((field) => field.header))

// ── Where building ────────────────────────────────────────────────────────────

/**
 * Mirrors the builder's generateWhere so the worker resolves the exact same
 * contacts the user saw when they triggered the export. When an explicit list
 * of `contactIds` was sent the filter is ignored; otherwise the Contacts list's
 * keyword + saved contact filter where is used.
 */
export const buildBaseWhere = (data: ExportData): Record<string, unknown> => {
  const where: Record<string, unknown> = { workspaceId: data.workspaceId }

  if (!data.filter) {
    where.id = { in: data.contactIds }
    addAssignedContactScope(where, data.restrictToAssignedUserId)
    return where
  }

  // The Contacts list's own where, so an export selects exactly the contacts
  // the user saw (same keyword search, same email/phone pruning).
  return buildContactListWhere({
    workspaceId: data.workspaceId,
    keyword: data.filter.keyword,
    contactFilter: data.filter.contactFilter,
    restrictToAssignedUserId: data.restrictToAssignedUserId,
    includeEmailAndPhone: data.canExportEmailAndPhone === true,
  })
}

const addAssignedContactScope = (
  where: Record<string, unknown>,
  restrictToAssignedUserId?: string,
) => {
  if (!restrictToAssignedUserId) {
    return
  }

  const conversation =
    typeof where.conversation === "object" &&
    where.conversation !== null &&
    !Array.isArray(where.conversation)
      ? where.conversation
      : {}

  where.conversation = {
    ...conversation,
    assignedUserId: restrictToAssignedUserId,
  }
}

// ── Selected-field resolution ─────────────────────────────────────────────────

type RawField = { type: "tag" | "custom" | "contact"; value: string }

/** Splits the raw field keys into typed entries by their prefix. */
const parseRawFields = (fields: string[]): RawField[] => {
  const parsed: RawField[] = []
  for (const field of fields) {
    if (field.startsWith(tagPrefix)) {
      parsed.push({ type: "tag", value: field.slice(tagPrefix.length) })
    } else if (field.startsWith(customFieldPrefix)) {
      parsed.push({
        type: "custom",
        value: field.slice(customFieldPrefix.length),
      })
    } else if (field.startsWith(contactFieldPrefix)) {
      parsed.push({
        type: "contact",
        value: field.slice(contactFieldPrefix.length),
      })
    }
  }
  return parsed
}

/** Loads a name-by-id map for the given ids, or an empty map when none. */
const loadNameMap = async (
  ids: string[],
  load: (ids: string[]) => Promise<{ id: string; name: string }[]>,
): Promise<Record<string, string>> => {
  if (ids.length === 0) {
    return {}
  }
  const rows = await load(ids)
  return Object.fromEntries(rows.map((row) => [row.id, row.name]))
}

const loadCustomFieldMap = async (
  ids: string[],
  workspaceId: string,
): Promise<Record<string, { name: string; type: CustomFieldType }>> => {
  if (ids.length === 0) {
    return {}
  }

  const rows = await customFieldService.findManyByIds({ workspaceId, ids })

  return Object.fromEntries(
    rows.map((row) => [
      row.id,
      {
        name: row.name,
        type: row.type,
      },
    ]),
  )
}

/**
 * Resolves the raw field keys into {@link SelectedField}s with display headers,
 * looking up tag and custom-field names from the database.
 */
export const buildSelectedFields = async (
  fields: string[],
  workspaceId: string,
): Promise<SelectedField[]> => {
  const rawFields = parseRawFields(fields)

  const idsOfType = (type: RawField["type"]): string[] =>
    rawFields.filter((field) => field.type === type).map((field) => field.value)

  const [tagNameById, customFieldById] = await Promise.all([
    loadNameMap(idsOfType("tag"), (ids) =>
      tagService.findManyByIds({ workspaceId, ids }),
    ),
    loadCustomFieldMap(idsOfType("custom"), workspaceId),
  ])

  return rawFields.map((field) => {
    if (field.type === "contact") {
      return {
        type: "contact",
        value: field.value,
        header: headerNames[field.value] ?? field.value,
      }
    }
    if (field.type === "custom") {
      const customField = customFieldById[field.value]
      return {
        type: "custom",
        value: field.value,
        header: customField?.name ?? field.value,
        customFieldType: customField?.type ?? "shortText",
      }
    }
    return {
      type: "tag",
      value: field.value,
      header: tagNameById[field.value] ?? field.value,
    }
  })
}

// ── Streaming helpers ─────────────────────────────────────────────────────────

/** Only the relations the selected columns render are loaded per page. */
export const resolveExportRelations = (
  selectedFields: SelectedField[],
): ContactExportRelations => {
  const valuesOf = (type: SelectedField["type"]) =>
    selectedFields
      .filter((field) => field.type === type)
      .map((field) => field.value)
  const contactColumns = new Set(valuesOf("contact"))

  let contactInboxes: ContactExportRelations["contactInboxes"] = "none"
  if (contactColumns.has(sourceUserIdField)) {
    contactInboxes = "all"
  } else if (contactColumns.has(contactIdField)) {
    contactInboxes = "earliest"
  }

  return {
    customFieldIds: valuesOf("custom"),
    tagIds: valuesOf("tag"),
    contactInboxes,
  }
}

/**
 * Fetches one page of contacts for the export, keyset-paginated on the bigint
 * primary key. Only `loopableItemsCount` rows are ever held in memory.
 */
const fetchContactPage = (
  baseWhere: Record<string, unknown>,
  lastId: string | null,
  relations: ContactExportRelations,
) =>
  contactRepository.listForExportPage({
    where: lastId ? { AND: [baseWhere, { id: { gt: lastId } }] } : baseWhere,
    limit: loopableItemsCount,
    relations,
  })

/**
 * Adds each contact's ad ids to a page: one query per page, not one per
 * contact.
 */
const withAdIds = async <Row extends { id: string }>(
  page: Row[],
  workspaceId: string,
): Promise<(Row & { adIds: string[] })[]> => {
  const adIdsByContact = await contactReferralEventService.listAdIdsByContacts({
    workspaceId,
    contactIds: page.map((contact) => contact.id),
  })
  return page.map((contact) => ({
    ...contact,
    adIds: adIdsByContact.get(contact.id) ?? [],
  }))
}

/** Updates the export's File row, scoped to its workspace. */
const updateExportFile = (
  ids: { fileId: string; workspaceId: string },
  values: Parameters<typeof fileRepository.updateForWorkspace>[0]["values"],
): Promise<unknown> =>
  fileRepository.updateForWorkspace({
    id: ids.fileId,
    workspaceId: ids.workspaceId,
    values,
  })

// H-3: Memory stays flat at one page whatever the size, so this cap only bounds
// how long one job holds a default-queue slot (a full export runs for hours,
// and a worker restart reruns it from the start). Narrow beyond it with filters.
const MAX_EXPORT_ROWS = 10_000_000

/** Progress is persisted at most this often; final counts are always written. */
const PROGRESS_INTERVAL_MS = 5000

// ── Handler ───────────────────────────────────────────────────────────────────

export const loopableExportContacts = async (data: ExportData) =>
  runJobWithAuditContext(
    {
      requestedUserId: data.requestedUserId,
      workspaceId: data.workspaceId,
      source: "default:exportContacts",
      ipAddress: data.ipAddress,
      userAgent: data.userAgent,
    },
    () => loopableExportContactsInner(data),
  )

const loopableExportContactsInner = async (data: ExportData) => {
  const { workspaceId, fileId, fields, outputPath, outputFormat } = data
  const fileIds = { fileId, workspaceId }

  if (outputFormat !== "csv") {
    return
  }

  const selectedFields = await buildSelectedFields(
    stripContactPIIFields(fields, data.canExportEmailAndPhone === true),
    workspaceId,
  )
  const workspace = await workspaceService.find({
    where: { id: workspaceId },
  })
  const workspaceTimezone =
    normalizeStoredTimezone(workspace?.timezone) ?? "UTC"
  const baseWhere = buildBaseWhere(data)

  const relations = resolveExportRelations(selectedFields)
  const canExportEmailAndPhone = data.canExportEmailAndPhone === true
  const includeAdIds = selectedFields.some(
    (field) => field.type === "contact" && field.value === adIdsField,
  )
  const upload = toUploadWriter(
    createUpload(outputPath, { contentType: "text/csv; charset=utf-8" }),
  )

  let totalRecords = 0
  let progressSavedAt = Date.now()

  try {
    await upload.write(`${UTF8_BOM}${buildHeaderLine(selectedFields)}`)

    let hitRowCap = false
    await chunkById(
      async (lastId) => {
        const page = await fetchContactPage(baseWhere, lastId, relations)
        const visiblePage = canExportEmailAndPhone
          ? page
          : page.map(maskContactInboxIdentifiers)
        return includeAdIds
          ? await withAdIds(visiblePage, workspaceId)
          : visiblePage
      },
      {
        chunkSize: loopableItemsCount,
        callback: async (page): Promise<boolean | undefined> => {
          await upload.write(
            buildCsvChunk(page, selectedFields, workspaceTimezone),
          )
          totalRecords += page.length

          // Progress for the export dialog, throttled: a large export has
          // thousands of pages.
          if (Date.now() - progressSavedAt >= PROGRESS_INTERVAL_MS) {
            await updateExportFile(fileIds, { meta: { totalRecords } })
            progressSavedAt = Date.now()
          }

          if (totalRecords >= MAX_EXPORT_ROWS) {
            hitRowCap = true
            return false
          }

          return
        },
      },
    )

    await upload.finish()

    if (hitRowCap) {
      throw new Error(
        `Export exceeded the ${MAX_EXPORT_ROWS.toLocaleString()}-row limit. Use filters to narrow the export.`,
      )
    }

    // No contact matched the filter — surface it as a failed export rather
    // than handing the user an empty file.
    const finalStatus =
      totalRecords === 0 ? fileStatuses.enum.failed : fileStatuses.enum.uploaded

    await updateExportFile(fileIds, {
      status: finalStatus,
      fileSize: String(upload.bytesWritten()),
      meta: { totalRecords },
    })

    if (finalStatus === fileStatuses.enum.uploaded) {
      await auditService.record({
        action: "export",
        detail: "exported contacts",
        userId: data.requestedUserId,
        workspaceId: data.workspaceId,
        source: "default:exportContacts",
      })
    }
  } catch (error) {
    await upload.abort()
    await updateExportFile(fileIds, {
      status: fileStatuses.enum.failed,
      meta: { totalRecords },
    })
    throw error
  }
}
