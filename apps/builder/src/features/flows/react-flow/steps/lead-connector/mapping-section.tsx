"use client"

import {
  LEAD_CONNECTOR_FALLBACK_MAX,
  LEAD_CONNECTOR_JSON_PATH_MAX,
  type LeadConnectorMapping,
} from "@chatbotx.io/flow-config"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  parseJsonPath,
  readJsonPath,
  stringifyJsonPathValue,
} from "@chatbotx.io/utils/json-path"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import {
  FormProvider,
  useFieldArray,
  useForm,
  useFormContext,
  useWatch,
} from "react-hook-form"
import { CustomFieldSelect } from "@/features/custom-fields/custom-field-select"
import {
  type LeadConnectorFormValues,
  VariableTextField,
} from "./action-fields"

const MAX_CHECKED_TEXT = 500

type Row = LeadConnectorFormValues["mapping"][number]
export type MappingDraft = Pick<Row, "jsonPath" | "outputFieldId">

export const toMappingFormValues = (
  mapping: LeadConnectorMapping[],
): LeadConnectorFormValues["mapping"] =>
  mapping.map((row) => ({ ...row, fallback: row.fallback ?? "" }))

/** A blank fallback means none: the custom field is then left as it is. */
export const buildMapping = (
  rows: LeadConnectorFormValues["mapping"],
): LeadConnectorMapping[] =>
  rows.map(({ jsonPath, outputFieldId, fallback }) => ({
    jsonPath: jsonPath.trim(),
    outputFieldId,
    ...(fallback === "" ? {} : { fallback }),
  }))

export const useMappingRowErrors = () => {
  const t = useTranslations()
  return ({ jsonPath, outputFieldId, fallback = "" }: Partial<Row>) => {
    const path = jsonPath?.trim() ?? ""
    const errors: Partial<Record<keyof Row, string>> = {}
    if (path === "") {
      errors.jsonPath = t("validation.form.required")
    } else if (path.length > LEAD_CONNECTOR_JSON_PATH_MAX) {
      errors.jsonPath = t("leadConnector.editor.errors.tooLong", {
        max: String(LEAD_CONNECTOR_JSON_PATH_MAX),
      })
    } else if (!parseJsonPath(path)) {
      errors.jsonPath = t("leadConnector.editor.errors.path")
    }
    if (!outputFieldId) {
      errors.outputFieldId = t("validation.form.required")
    }
    if (fallback.length > LEAD_CONNECTOR_FALLBACK_MAX) {
      errors.fallback = t("leadConnector.editor.errors.tooLong", {
        max: String(LEAD_CONNECTOR_FALLBACK_MAX),
      })
    }
    return errors
  }
}

const isBlank = ({ jsonPath, outputFieldId }: MappingDraft): boolean =>
  jsonPath.trim() === "" && !outputFieldId

/**
 * The mapping being filled in, before Add. It lives outside the step's form, so
 * Save has to `read` it too: nothing filled in may be dropped without a word.
 */
export const useMappingDraft = () => {
  const form = useForm<MappingDraft>({
    defaultValues: { jsonPath: "", outputFieldId: "" },
  })
  const rowErrors = useMappingRowErrors()
  // The picker's button takes no ref, so the form cannot focus it itself.
  const pickerRef = useRef<HTMLDivElement>(null)

  const showErrors = (
    errors: ReturnType<typeof rowErrors>,
    { shouldFocus = true } = {},
  ) => {
    form.clearErrors()
    for (const key of ["jsonPath", "outputFieldId"] as const) {
      if (errors[key]) {
        form.setError(key, { message: errors[key] })
      }
    }
    if (!shouldFocus) {
      return
    }
    if (errors.jsonPath) {
      form.setFocus("jsonPath")
    } else if (errors.outputFieldId) {
      pickerRef.current
        ?.querySelector<HTMLElement>('[role="combobox"]')
        ?.focus()
    }
  }

  return {
    form,
    pickerRef,
    isBlank: () => isBlank(form.getValues()),
    /** Whether the path alone is usable; shows what is wrong with it. */
    checkPath: (): boolean => {
      const { jsonPath } = rowErrors({ jsonPath: form.getValues("jsonPath") })
      showErrors({ jsonPath })
      return !jsonPath
    },
    /** The finished row, or undefined after showing what is missing. */
    read: (options?: { shouldFocus?: boolean }): Row | undefined => {
      const values = form.getValues()
      const errors = rowErrors(values)
      showErrors(errors, options)
      return Object.keys(errors).length > 0
        ? undefined
        : { ...values, jsonPath: values.jsonPath.trim(), fallback: "" }
    },
  }
}

type MappingSectionProps = {
  draft: ReturnType<typeof useMappingDraft>
  /** The shown JSON response, or undefined when there is none. */
  response: unknown
}

/** Picks response values to save to custom fields. */
export const MappingSection = ({ draft, response }: MappingSectionProps) => {
  const t = useTranslations()
  const { form: draftForm } = draft
  const { control } = useFormContext<LeadConnectorFormValues>()
  const { fields, append, remove } = useFieldArray({ control, name: "mapping" })
  const [jsonPath, outputFieldId] = useWatch({
    control: draftForm.control,
    name: ["jsonPath", "outputFieldId"],
  })
  const [checked, setChecked] = useState<{ path: string; response: unknown }>()

  const handleCheck = () => {
    setChecked(
      draft.checkPath()
        ? { path: draftForm.getValues("jsonPath"), response }
        : undefined,
    )
  }

  const handleAdd = () => {
    const row = draft.read()
    if (row) {
      append(row, { shouldFocus: false })
      draftForm.reset()
    }
  }

  const handleClear = () => {
    draftForm.reset()
    draftForm.setFocus("jsonPath")
  }

  const checkResult = () => {
    if (checked?.path !== jsonPath || checked.response !== response) {
      return ""
    }
    if (response === undefined) {
      return t("leadConnector.editor.mapping.runTestFirst")
    }
    const text = stringifyJsonPathValue(readJsonPath(response, jsonPath))
    if (text === undefined) {
      return t("leadConnector.editor.mapping.nothingFound")
    }
    return text.length > MAX_CHECKED_TEXT
      ? `${text.slice(0, MAX_CHECKED_TEXT)}…`
      : text
  }

  const pathLabel = t("leadConnector.editor.mapping.jsonPath")
  const saveToLabel = t("leadConnector.editor.mapping.saveTo")
  const fallbackLabel = t("leadConnector.editor.mapping.fallback")

  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-medium">{t("leadConnector.editor.mapping.title")}</h3>

      <FormProvider {...draftForm}>
        <div className="flex flex-col gap-3 rounded-md border p-3">
          <div className="flex items-end gap-2">
            <InputField<MappingDraft>
              label={pathLabel}
              name="jsonPath"
              onInput={() => draftForm.clearErrors("jsonPath")}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  handleCheck()
                }
              }}
              placeholder="contact.id"
              required
            />
            <Button
              className="h-9"
              onClick={handleCheck}
              type="button"
              variant="outline"
            >
              {t("leadConnector.editor.mapping.check")}
            </Button>
          </div>
          <p
            className="max-h-32 overflow-auto whitespace-pre-wrap break-all text-xs empty:hidden"
            data-check-result
            role="status"
          >
            {checkResult()}
          </p>
          <div className="flex flex-col gap-2" ref={draft.pickerRef}>
            <span aria-hidden="true" className="font-medium leading-none">
              {saveToLabel}
            </span>
            <CustomFieldSelect
              ariaLabel={saveToLabel}
              label=""
              name="outputFieldId"
              onValueChange={() => draftForm.clearErrors("outputFieldId")}
            />
          </div>
          <div className="flex gap-2">
            <Button
              className="flex-1"
              onClick={handleAdd}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.add")}
            </Button>
            {isBlank({ jsonPath, outputFieldId }) ? null : (
              <Button
                onClick={handleClear}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("actions.clear")}
              </Button>
            )}
          </div>
        </div>
      </FormProvider>

      {fields.length > 0 ? (
        <>
          <p className="text-muted-foreground text-xs">
            {t("leadConnector.editor.help.fallback")}
          </p>
          <ul className="flex flex-col gap-3">
            {fields.map((field, index) => {
              const row = index + 1
              return (
                <li
                  className="flex items-start gap-2 rounded-md border p-3"
                  key={field.id}
                >
                  <div className="grid min-w-0 flex-1 grid-cols-1 gap-2">
                    <InputField<LeadConnectorFormValues>
                      aria-label={`${pathLabel} ${row}`}
                      name={`mapping.${index}.jsonPath`}
                    />
                    <CustomFieldSelect
                      ariaLabel={`${saveToLabel} ${row}`}
                      label=""
                      name={`mapping.${index}.outputFieldId`}
                    />
                    <span
                      aria-hidden="true"
                      className="text-muted-foreground text-xs"
                    >
                      {fallbackLabel}
                    </span>
                    <VariableTextField
                      hideLabel
                      label={`${fallbackLabel} ${row}`}
                      name={`mapping.${index}.fallback`}
                    />
                  </div>
                  <Button
                    aria-label={`${t("actions.remove")} ${row}`}
                    onClick={() => remove(index)}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    <XIcon aria-hidden="true" className="size-4" />
                  </Button>
                </li>
              )
            })}
          </ul>
        </>
      ) : null}
    </section>
  )
}
