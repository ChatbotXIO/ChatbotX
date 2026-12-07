import type {
  ConversionEventImportColumnMap,
  ConversionEventImportReason,
} from "@chatbotx.io/database/partials"
import { cleanText } from "@chatbotx.io/imports/parsers"
import {
  datePartOf,
  filterValueToUtcIso,
  hasTimeComponent,
  isRealCalendarDate,
} from "@chatbotx.io/utils/datetime"
import type { ConversionEventImportRow } from "./conversion-event-import"
import { conversionImportRowErrors } from "./import-error-table"

export type ConversionEventRowResult =
  | { ok: true; row: ConversionEventImportRow }
  | {
      ok: false
      error: string
      /** The stable code of why (`conversionImportRowErrors`). */
      code: string
      reason: ConversionEventImportReason
    }

const MAX_TEXT_LENGTH = 255
/**
 * Event and order ids feed the identity hash and the duplicate check, so they are
 * read whole: a cell is cut here only to refuse it, never to shorten it (two ids
 * sharing a prefix would collapse into one event).
 */
const MAX_ID_LENGTH = 1000
/** An order number as the Orders table shows it (`#1042`) or as plain digits. */
const ORDER_NUMBER_PATTERN = /^#?\d{1,9}$/
const EPOCH_SECONDS = /^\d{10}$/
const EPOCH_MILLISECONDS = /^\d{13}$/
const THOUSANDS_GROUPED = /^\d{1,3}(,\d{3})+(\.\d+)?$/
const MS_PER_SECOND = 1000
const MIN_EPOCH_SECONDS = 1e9
const MAX_EPOCH_SECONDS = 1e10
const MIN_EPOCH_MILLISECONDS = 1e12
const MAX_EPOCH_MILLISECONDS = 1e13

const rowFailure = (
  key: keyof typeof conversionImportRowErrors,
): Extract<ConversionEventRowResult, { ok: false }> => {
  const { code, reason, message } = conversionImportRowErrors[key]
  return { ok: false, reason, code, error: message }
}

const read = (
  row: Record<string, unknown>,
  column: string | undefined,
): unknown => (column ? row[column] : undefined)

/** A text cell; a number cell (an id typed as a number in a workbook) becomes its digits. */
const textOf = (
  raw: unknown,
  maxLength = MAX_TEXT_LENGTH,
): string | undefined =>
  cleanText(typeof raw === "number" ? String(raw) : raw, maxLength)

const naiveWallClock = (date: Date): string => date.toISOString().slice(0, 19)

const isValidDate = (date: Date): boolean => !Number.isNaN(date.getTime())

/**
 * The instant of an event-time cell. A workbook date or a time written without a
 * zone is a wall clock in the import's timezone; a value with an offset or `Z`,
 * and an epoch in seconds or milliseconds, is exact. Null when unreadable.
 */
export const parseEventTime = (raw: unknown, zone: string): Date | null => {
  try {
    if (raw instanceof Date) {
      return isValidDate(raw)
        ? new Date(filterValueToUtcIso(naiveWallClock(raw), zone))
        : null
    }
    const text = typeof raw === "number" ? String(raw) : cleanText(raw, 64)
    if (!text) {
      return null
    }
    if (EPOCH_SECONDS.test(text) || EPOCH_MILLISECONDS.test(text)) {
      const epoch = Number(text)
      if (epoch >= MIN_EPOCH_MILLISECONDS && epoch < MAX_EPOCH_MILLISECONDS) {
        return new Date(epoch)
      }
      return epoch >= MIN_EPOCH_SECONDS && epoch < MAX_EPOCH_SECONDS
        ? new Date(epoch * MS_PER_SECOND)
        : null
    }
    if (!isRealCalendarDate(datePartOf(text))) {
      return null
    }
    const literal = hasTimeComponent(text)
      ? text
      : `${datePartOf(text)}T00:00:00`
    const instant = new Date(filterValueToUtcIso(literal, zone))
    return isValidDate(instant) ? instant : null
  } catch {
    return null
  }
}

/**
 * A plain decimal for Meta: a number cell as it is, a text cell without spaces or
 * thousands commas. `12,50` stays text and is refused later: it is 12.50 or 1250.
 */
const parseValue = (raw: unknown): string | undefined => {
  if (typeof raw === "number") {
    return String(raw)
  }
  const text = cleanText(raw, 40)?.replaceAll(" ", "")
  return text && THOUSANDS_GROUPED.test(text) ? text.replaceAll(",", "") : text
}

/**
 * Reads one row of a conversion-events file into what the business module
 * validates and stores. No database access. A row with no customer column filled
 * is `identityNotFound`; a missing or unreadable event time is `invalid`. The
 * event name, amount and currency are checked later, against the kind of customer
 * the row turns out to be.
 */
export const extractConversionEventRow = (
  raw: Record<string, unknown>,
  columnMap: ConversionEventImportColumnMap,
  options: { rowNumber: number; timezone: string },
): ConversionEventRowResult => {
  const psid = textOf(read(raw, columnMap.psid))
  const phone = textOf(read(raw, columnMap.phone), 40)
  const email = textOf(read(raw, columnMap.email), 320)
  if (!(psid || phone || email)) {
    return rowFailure("noCustomer")
  }
  const orderNumberText = textOf(read(raw, columnMap.orderNumber), 40)
  if (orderNumberText && !ORDER_NUMBER_PATTERN.test(orderNumberText)) {
    return rowFailure("orderNumberInvalid")
  }
  const eventId = textOf(read(raw, columnMap.eventId), MAX_ID_LENGTH + 1)
  const orderId = textOf(read(raw, columnMap.orderId), MAX_ID_LENGTH + 1)
  if (
    (eventId?.length ?? 0) > MAX_ID_LENGTH ||
    (orderId?.length ?? 0) > MAX_ID_LENGTH
  ) {
    return rowFailure("idTooLong")
  }
  const timeCell = read(raw, columnMap.eventTime)
  const hasTimeCell = timeCell instanceof Date || textOf(timeCell, 64)
  // A row that names an order may leave the time empty: it comes from the order.
  const occurredAt =
    orderNumberText && !hasTimeCell
      ? undefined
      : parseEventTime(timeCell, options.timezone)
  if (occurredAt === null) {
    return rowFailure("eventTimeInvalid")
  }
  const currency = textOf(read(raw, columnMap.currency), 10)
  return {
    ok: true,
    row: {
      rowNumber: options.rowNumber,
      eventId,
      eventName: textOf(read(raw, columnMap.eventName), 100),
      occurredAt,
      psid,
      phone,
      email,
      orderId,
      orderNumber: orderNumberText
        ? Number(orderNumberText.replace("#", ""))
        : undefined,
      value: parseValue(read(raw, columnMap.value)),
      currency: currency?.toUpperCase(),
    },
  }
}
