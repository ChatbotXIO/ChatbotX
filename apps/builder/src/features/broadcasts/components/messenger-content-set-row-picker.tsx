"use client"

import type { ContentSetRow } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { ArrowDownIcon, ArrowUpIcon, RotateCcwIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useFormContext, useWatch } from "react-hook-form"
import {
  type ContentSetTarget,
  contentSetRowKey,
  isSameContentSetRow,
  rowPageCount,
} from "../lib/content-set-rows"
import { useContentSetRows } from "./content-set-rows-controller"
import { ReplaceEditedDialog } from "./replace-edited-dialog"

const rowName = (row: ContentSetRow): string =>
  `${row.templateName} (${row.language}) · ${row.setName}`

/**
 * "Bộ nội dung cho tất cả Trang": lists every "template · set" pair the
 * connected Pages offer, with how many Pages have it. Choosing one adds those
 * Pages with that template filled from the set. Chosen rows keep their order:
 * a later row replaces an earlier one on a shared Page. Hidden when no Page
 * template has a set and nothing is chosen.
 */
export function MessengerContentSetRowPicker() {
  const t = useTranslations()
  const controller = useContentSetRows()
  const { rows, choices, candidates, pendingCount } = controller
  const { control } = useFormContext()
  const cards = (useWatch({ control, name: "targets" }) ??
    []) as ContentSetTarget[]
  const editedCount = controller.editedInboxIdsOf(cards).length
  const available = choices.filter(
    (choice) => !rows.some((row) => isSameContentSetRow(row, choice.row)),
  )

  if (choices.length === 0 && rows.length === 0) {
    return null
  }

  const pagesLabel = (count: number) =>
    t("messenger.messageTemplate.contentSets.broadcast.usagePages", { count })

  return (
    <section
      aria-label={t(
        "messenger.messageTemplate.contentSets.broadcast.pickerLabel",
      )}
      className="flex flex-col gap-2"
    >
      <h3 className="font-medium text-sm">
        {t("messenger.messageTemplate.contentSets.broadcast.pickerLabel")}
      </h3>
      <Select
        // A choice is keyed by its row, never by its position: picking one
        // removes it from the list, so positions shift under the select.
        items={available.map((choice) => ({
          value: contentSetRowKey(choice.row),
          label: `${rowName(choice.row)} · ${pagesLabel(choice.pages)}`,
        }))}
        onValueChange={(value) => {
          const choice = available.find(
            (item) => contentSetRowKey(item.row) === value,
          )
          if (choice) {
            controller.selectRow(choice.row)
          }
        }}
        value=""
      >
        <SelectTrigger
          aria-label={t(
            "messenger.messageTemplate.contentSets.broadcast.pickerLabel",
          )}
          className="w-full"
          disabled={available.length === 0}
        >
          <SelectValue
            placeholder={t(
              "messenger.messageTemplate.contentSets.broadcast.rowPlaceholder",
            )}
          />
        </SelectTrigger>
        <SelectContent>
          {available.map((choice) => (
            <SelectItem
              key={contentSetRowKey(choice.row)}
              value={contentSetRowKey(choice.row)}
            >
              {rowName(choice.row)} · {pagesLabel(choice.pages)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {editedCount > 0 && (
        <Button
          className="w-fit"
          onClick={controller.restoreAllEdited}
          size="sm"
          type="button"
          variant="outline"
        >
          <RotateCcwIcon className="size-3.5" />
          {t("messenger.messageTemplate.contentSets.broadcast.restoreAll", {
            count: editedCount,
          })}
        </Button>
      )}
      {rows.length > 0 && (
        <ol className="flex flex-col gap-1.5">
          {rows.map((row, index) => {
            const pages = rowPageCount(row, candidates)
            return (
              <li
                className="flex items-center gap-2 rounded-md bg-muted px-2.5 py-1 text-sm"
                data-testid="content-set-row"
                key={rowName(row)}
              >
                <span
                  aria-hidden="true"
                  className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground text-xs"
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <strong>{rowName(row)}</strong>
                  {" · "}
                  {pages > 0
                    ? pagesLabel(pages)
                    : t(
                        "messenger.messageTemplate.contentSets.broadcast.rowUnavailable",
                      )}
                </span>
                {rows.length > 1 && (
                  <>
                    <Button
                      aria-label={t(
                        "messenger.messageTemplate.contentSets.broadcast.moveUp",
                        { name: rowName(row) },
                      )}
                      className="size-7"
                      disabled={index === 0}
                      onClick={() => controller.moveRow(index, -1)}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <ArrowUpIcon className="size-3.5" />
                    </Button>
                    <Button
                      aria-label={t(
                        "messenger.messageTemplate.contentSets.broadcast.moveDown",
                        { name: rowName(row) },
                      )}
                      className="size-7"
                      disabled={index === rows.length - 1}
                      onClick={() => controller.moveRow(index, 1)}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <ArrowDownIcon className="size-3.5" />
                    </Button>
                  </>
                )}
                <Button
                  aria-label={t(
                    "messenger.messageTemplate.contentSets.broadcast.removeRow",
                    { name: rowName(row) },
                  )}
                  className="size-7"
                  onClick={() => controller.removeRow(index)}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <XIcon className="size-3.5" />
                </Button>
              </li>
            )
          })}
        </ol>
      )}
      <ReplaceEditedDialog
        editedCount={pendingCount ?? 0}
        onCancel={controller.cancelPending}
        onConfirm={controller.confirmPending}
        open={pendingCount !== null}
      />
    </section>
  )
}
