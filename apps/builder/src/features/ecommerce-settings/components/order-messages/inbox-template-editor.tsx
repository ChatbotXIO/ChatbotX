"use client"

import {
  type OrderMessageParamValue,
  type OrderMessageTemplate,
  orderMessageFields,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Loader2Icon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"

/** A template the inbox may use, with the variables it has. */
export type TemplateChoice = {
  id: string
  label: string
  parameters: Array<{ key: string; label: string }>
}

/** A fixed text instead of an order detail. */
const FIXED_TEXT = "text"

/** What each variable starts as: the order number first, then the customer and total. */
const DEFAULT_FIELDS = [
  "orderNumber",
  "customerName",
  "total",
  "itemsSummary",
  "shippingAddress",
] as const

const defaultParams = (
  parameters: TemplateChoice["parameters"],
): Record<string, OrderMessageParamValue> =>
  Object.fromEntries(
    parameters.map((parameter, index) => [
      parameter.key,
      { field: DEFAULT_FIELDS[index] ?? "orderNumber" },
    ]),
  )

/** The variable's option in the picker: an order field, the fixed text, or none. */
const selectValueOf = (param: OrderMessageParamValue | undefined) => {
  if (param === undefined) {
    return null
  }
  return "text" in param ? FIXED_TEXT : param.field
}

type InboxTemplateEditorProps = {
  inboxName: string
  choices: TemplateChoice[]
  isLoading: boolean
  value: OrderMessageTemplate | undefined
  onChange: (value: OrderMessageTemplate | undefined) => void
  /** Locks the template picker (the channel refuses this inbox). */
  disabled?: boolean
  /** Shown next to the inbox name (a status of the inbox). */
  badge?: ReactNode
  /** Shown under the template picker (why it is locked, a warning). */
  notice?: ReactNode
}

/** One channel inbox: its template and what fills each of the template's variables. */
export function InboxTemplateEditor({
  inboxName,
  choices,
  isLoading,
  value,
  onChange,
  disabled = false,
  badge,
  notice,
}: InboxTemplateEditorProps) {
  const t = useTranslations("ecommerceSettings.orderMessages")
  const tFields = useTranslations("ecommerceSettings.orderMessages.fields")
  const selected = choices.find((choice) => choice.id === value?.templateId)
  const templateItems = choices.map((choice) => ({
    value: choice.id,
    label: choice.label,
  }))
  const fieldItems = [
    ...orderMessageFields.options.map((field) => ({
      value: field,
      label: tFields(field),
    })),
    { value: FIXED_TEXT, label: t("fixedText") },
  ]

  const setParam = (key: string, param: OrderMessageParamValue) => {
    if (value) {
      onChange({ ...value, params: { ...value.params, [key]: param } })
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <p className="min-w-0 truncate font-medium text-sm">{inboxName}</p>
          {badge}
        </div>
        {value && !disabled ? (
          <Button
            aria-label={t("remove")}
            onClick={() => onChange(undefined)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <XIcon className="size-4" />
          </Button>
        ) : null}
      </div>
      <Select
        items={templateItems}
        onValueChange={(next) => {
          const choice = choices.find((item) => item.id === next)
          if (choice) {
            onChange({
              templateId: choice.id,
              params: defaultParams(choice.parameters),
            })
          }
        }}
        value={value?.templateId ?? null}
      >
        <SelectTrigger
          aria-label={t("template")}
          className="w-full"
          disabled={disabled || isLoading || choices.length === 0}
        >
          {isLoading ? <Loader2Icon className="size-4 animate-spin" /> : null}
          <SelectValue
            placeholder={
              choices.length === 0 && !isLoading
                ? t("noTemplates")
                : t("templatePlaceholder")
            }
          />
        </SelectTrigger>
        <SelectContent>
          {templateItems.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {notice}
      {value && !selected && !isLoading && !disabled ? (
        <p className="text-destructive text-xs">{t("templateMissing")}</p>
      ) : null}
      {value && selected && !disabled
        ? selected.parameters.map((parameter) => {
            const param = value.params[parameter.key]
            const isText = param !== undefined && "text" in param
            return (
              <div
                className="grid items-center gap-2 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]"
                key={parameter.key}
              >
                <Label className="font-mono font-normal text-muted-foreground text-xs">
                  {parameter.label}
                </Label>
                <div className="flex min-w-0 flex-col gap-2">
                  <Select
                    items={fieldItems}
                    onValueChange={(next) => {
                      if (next === FIXED_TEXT) {
                        setParam(parameter.key, { text: "" })
                      } else if (typeof next === "string") {
                        setParam(parameter.key, {
                          field: orderMessageFields.parse(next),
                        })
                      }
                    }}
                    value={selectValueOf(param)}
                  >
                    <SelectTrigger
                      aria-label={parameter.label}
                      className="w-full"
                    >
                      <SelectValue placeholder={t("fieldPlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      {fieldItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {isText ? (
                    <Input
                      aria-label={t("fixedText")}
                      maxLength={500}
                      onChange={(event) =>
                        setParam(parameter.key, { text: event.target.value })
                      }
                      value={param.text}
                    />
                  ) : null}
                </div>
              </div>
            )
          })
        : null}
    </div>
  )
}
