import { valueShapeOf } from "@chatbotx.io/utils/contact-filter-value-format"
import {
  type ExactMatchValueReason,
  exactMatchValueReason,
  getExactMatchField,
  MAX_CONTACT_IDENTIFIER_LENGTH,
} from "@chatbotx.io/utils/contact-identifier"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import type { UseFormClearErrors, UseFormSetError } from "react-hook-form"

type ValueErrorForm = {
  value: unknown
}

type UseExactMatchValueErrorProps = {
  field: string | undefined
  operator: string | undefined
  value: unknown
  /** Name of the field in the picker, spelled in the "not a valid" reason. */
  label: string
  /** The flow Condition step is the only surface that resolves `{{variables}}`. */
  enableVariables: boolean
  setError: UseFormSetError<ValueErrorForm>
  clearErrors: UseFormClearErrors<ValueErrorForm>
}

/**
 * Explains, under the value input, why a typed `is`/`is not` value of
 * `contactId` or a channel id cannot be saved. The reason comes from the shared
 * `exactMatchValueReason`, so it never disagrees with the schema that blocks
 * Save. Nothing is shown for an empty input, so an untouched dialog stays quiet.
 * It is set as the field's form error, which `FormMessage` renders and wires to
 * the input (`aria-describedby`, `aria-invalid`).
 */
export const useExactMatchValueError = ({
  field,
  operator,
  value,
  label,
  enableVariables,
  setError,
  clearErrors,
}: UseExactMatchValueErrorProps) => {
  const t = useTranslations()
  const exact = field ? getExactMatchField(field) : undefined
  const isScalar =
    exact !== undefined &&
    operator !== undefined &&
    valueShapeOf(exact.operatorShapes, operator) === "scalar"
  const reason: ExactMatchValueReason | undefined =
    exact && operator && isScalar && typeof value === "string" && value !== ""
      ? exactMatchValueReason(exact, {
          operator,
          value,
          allowPlaceholders: enableVariables,
        })
      : undefined

  const message =
    reason === undefined
      ? undefined
      : t(`condition.exactMatch.${reason}`, {
          field: label,
          max: MAX_CONTACT_IDENTIFIER_LENGTH,
        })

  // Set again on every keystroke: react-hook-form drops a manual error when
  // the field changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` re-asserts the error after react-hook-form clears it.
  useEffect(() => {
    if (message) {
      setError("value", { type: "custom", message })
    } else {
      clearErrors("value")
    }
  }, [message, value, setError, clearErrors])
}
