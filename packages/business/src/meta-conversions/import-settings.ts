import type { ConversionEventImportMeta } from "@chatbotx.io/database/partials"
import { isValidTimezone } from "@chatbotx.io/utils/timezone"
import { ConversionEventImportError } from "./import-error-table"

/**
 * The one check of an import's settings, shared by starting an import and the
 * sample test: a zone the file's times can be read in, and a mapping with a
 * customer, a time (or an order to take it from) and an event.
 */
export function assertConversionImportSettings(
  settings: Pick<
    ConversionEventImportMeta,
    "columnMap" | "defaultEventName"
  > & {
    timezone?: string
  },
): void {
  if (settings.timezone !== undefined && !isValidTimezone(settings.timezone)) {
    throw new ConversionEventImportError("timezoneInvalid")
  }
  const { columnMap, defaultEventName } = settings
  if (
    !(
      (columnMap.psid || columnMap.phone || columnMap.email) &&
      (columnMap.eventTime || columnMap.orderNumber) &&
      (columnMap.eventName || defaultEventName)
    )
  ) {
    throw new ConversionEventImportError("columnMapInvalid")
  }
}
