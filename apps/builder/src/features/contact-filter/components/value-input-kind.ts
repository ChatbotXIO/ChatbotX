import {
  type FormFieldType,
  formFieldTypes,
} from "@chatbotx.io/database/partials"
import type { CustomFieldValueInputKind } from "./custom-field-filter-config"

export type ValueInputKind =
  | CustomFieldValueInputKind
  | "select"
  | "multiSelect"
  | "textList"

/** The input a field resolves to, whichever filter family (custom, static, ...) decided it. */
export type ResolvedValueInput = {
  kind: ValueInputKind
  defaultValue: string | string[]
}

export const resolveValueInputKind = (
  input: ResolvedValueInput | undefined,
  valueType: FormFieldType | null,
): ValueInputKind => {
  if (input) {
    return input.kind
  }

  switch (valueType) {
    case formFieldTypes.enum.select:
      return "select"
    case formFieldTypes.enum.multiSelect:
      return "multiSelect"
    case formFieldTypes.enum.text:
      return "text"
    case formFieldTypes.enum.number:
      return "number"
    case formFieldTypes.enum.datetime:
      return "datetime"
    case formFieldTypes.enum.boolean:
      return "boolean"
    default:
      return "none"
  }
}

export const DATETIME_VALUE_INPUT_KINDS = new Set<ValueInputKind>([
  "date",
  "datetime",
  "datetimeInterval",
])
