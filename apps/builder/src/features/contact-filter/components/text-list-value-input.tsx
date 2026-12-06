"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { MAX_EXACT_MATCH_LIST_VALUES } from "@chatbotx.io/utils/contact-filter-value-format"
import { useTranslations } from "next-intl"
import { useId, useMemo, useState } from "react"
import { useController } from "react-hook-form"
import { parseTextList } from "../lib/parse-text-list"

/** Invalid values spelled out under the box before the rest are left to the count. */
const MAX_SHOWN_INVALID_VALUES = 5

type TextListValueInputProps = {
  /** Form field holding the list (`string[]`). */
  name: string
  /** Reads one pasted value; `null` when it is not valid. */
  normalize: (raw: string) => string | null
  /** Ids the sender chose may hold commas: only line breaks separate them. */
  freeText?: boolean
  placeholder?: string
}

/**
 * A paste box for a list of typed values (ids). The form receives the cleaned
 * list: values normalized and deduplicated, with any invalid ones kept as typed
 * so the condition does not validate until they are fixed or removed.
 */
export const TextListValueInput = ({
  name,
  normalize,
  freeText = false,
  placeholder,
}: TextListValueInputProps) => {
  const t = useTranslations()
  const statusId = useId()
  const { field } = useController({ name })
  const [text, setText] = useState(() =>
    Array.isArray(field.value) ? field.value.join("\n") : "",
  )
  const parsed = useMemo(
    () => parseTextList(text, normalize, { freeText }),
    [text, normalize, freeText],
  )

  const update = (nextText: string) => {
    setText(nextText)
    const next = parseTextList(nextText, normalize, { freeText })
    field.onChange([...next.values, ...next.invalid])
  }

  const hasText = text.trim() !== ""
  const overLimit = parsed.values.length - MAX_EXACT_MATCH_LIST_VALUES
  const summary = [
    t("condition.textList.count", { count: parsed.values.length }),
    parsed.duplicates > 0
      ? t("condition.textList.duplicates", { count: parsed.duplicates })
      : null,
    parsed.invalid.length > 0
      ? t("condition.textList.invalid", { count: parsed.invalid.length })
      : null,
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <div className="flex flex-col gap-2">
      <Textarea
        aria-describedby={statusId}
        aria-label={t("condition.textList.label")}
        className="max-h-56 min-h-28 font-mono text-sm"
        onChange={(event) => update(event.target.value)}
        placeholder={placeholder}
        value={text}
      />
      <div className="flex items-start justify-between gap-3">
        <div
          aria-live="polite"
          className="flex min-w-0 flex-col gap-1 text-xs"
          id={statusId}
          role="status"
        >
          {hasText ? (
            <span className="text-muted-foreground">{summary}</span>
          ) : null}
          {parsed.invalid.length > 0 ? (
            <span className="break-all text-destructive">
              {t("condition.textList.invalidValues", {
                values: parsed.invalid
                  .slice(0, MAX_SHOWN_INVALID_VALUES)
                  .join(", "),
              })}
            </span>
          ) : null}
          {overLimit > 0 ? (
            <span className="text-destructive">
              {t("condition.textList.overLimit", {
                max: MAX_EXACT_MATCH_LIST_VALUES,
                extra: overLimit,
              })}
            </span>
          ) : null}
        </div>
        {hasText ? (
          <Button
            className="shrink-0"
            onClick={() => update("")}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("condition.textList.clearAll")}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
