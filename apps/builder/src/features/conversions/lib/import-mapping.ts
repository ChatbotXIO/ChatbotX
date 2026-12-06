import type {
  ConversionEventImportColumnMap,
  ConversionEventImportField,
} from "@chatbotx.io/database/partials"

/** The fields of a row in the order the mapping step lists them. */
export const IMPORT_FIELDS = [
  "eventTime",
  "eventName",
  "phone",
  "email",
  "psid",
  "value",
  "currency",
  "orderNumber",
  "orderId",
  "eventId",
] as const satisfies readonly ConversionEventImportField[]

export const importFieldLabelKey = {
  eventTime: "conversions.imports.fields.eventTime",
  eventName: "conversions.imports.fields.eventName",
  phone: "conversions.imports.fields.phone",
  email: "conversions.imports.fields.email",
  psid: "conversions.imports.fields.psid",
  value: "conversions.imports.fields.value",
  currency: "conversions.send.what.currency",
  orderNumber: "conversions.imports.fields.orderNumber",
  orderId: "conversions.imports.fields.orderId",
  eventId: "conversions.imports.fields.eventId",
} as const satisfies Record<ConversionEventImportField, string>

/** One line under a field that says what it is for. */
export const importFieldHintKey = {
  eventTime: "conversions.imports.fieldHints.eventTime",
  eventName: "conversions.imports.fieldHints.eventName",
  phone: "conversions.imports.fieldHints.customer",
  email: "conversions.imports.fieldHints.customer",
  psid: "conversions.imports.fieldHints.psid",
  value: "conversions.imports.fieldHints.value",
  currency: "conversions.imports.fieldHints.currency",
  orderNumber: "conversions.imports.fieldHints.orderNumber",
  orderId: "conversions.imports.fieldHints.orderId",
  eventId: "conversions.imports.fieldHints.eventId",
} as const satisfies Record<ConversionEventImportField, string>

export type MappingIssue = "customer" | "time" | "event"

/**
 * What the file still lacks to be read as events: a column that says who (phone,
 * email or the customer's id on the channel), when (or an order number, which
 * brings its own time), and what happened (a column, or one event for every row).
 */
export function mappingIssue(
  map: ConversionEventImportColumnMap,
  defaultEvent: string,
): MappingIssue | null {
  if (!(map.phone || map.email || map.psid)) {
    return "customer"
  }
  if (!(map.eventTime || map.orderNumber)) {
    return "time"
  }
  if (!map.eventName && defaultEvent.trim() === "") {
    return "event"
  }
  return null
}

/** The map with one field set to a column, or cleared when `column` is null. */
export function withColumn(
  map: ConversionEventImportColumnMap,
  field: ConversionEventImportField,
  column: string | null,
): ConversionEventImportColumnMap {
  const { [field]: _removed, ...others } = map
  return column === null ? others : { ...others, [field]: column }
}
