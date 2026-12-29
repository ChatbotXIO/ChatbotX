"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { PencilIcon, RotateCcwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useId, useMemo, useState } from "react"
import {
  type ContentSetCopy,
  type ContentSetPageEffect,
  type ContentSetValues,
  effectOn,
  movesDefaultOn,
  setNamed,
} from "./lib/content-sets"
import { TruncatedText } from "./truncated-text"

/** "Chỉ Trang này" saves on the template being edited; "Nhiều Trang" on a checked set of Pages. */
export type ContentSetScope = "one" | "many"

/** Which rows of the checklist are shown; it never changes the selection. */
type PageFilter = "all" | "shared" | "custom" | "incompatible"

type ContentSetsPageListProps = {
  anchorId: string
  scope: ContentSetScope
  onScopeChange: (scope: ContentSetScope) => void
  /** Copies that can share the values (anchor first). */
  usable: ContentSetCopy[]
  /** Same name and language but other fields: shown, never selectable. */
  incompatible: ContentSetCopy[]
  selected: ReadonlySet<string>
  onSelectedChange: (selected: Set<string>) => void
  /** The set being saved (the name the Pages hold it under) and its shared values. */
  setName: string
  /** The shared values the editor opened with. */
  start: ContentSetValues
  next: ContentSetValues
  /** The user ticked "default", which moves the default of Pages whose default is another set. */
  makesDefault: boolean
  /** The set being renamed: only Pages that have it can take the new name. */
  renameFrom: string | null
  /** The parameter keys in display order, to summarize a Page's own values. */
  keys: string[]
  /** Pages in custom mode, with their own values. */
  customValues: ReadonlyMap<string, ContentSetValues>
  /** The Page whose own fields are open (one at a time), if any. */
  openId: string | null
  /** Pencil: sets the Page to custom and opens it, or toggles its fields. */
  onEdit: (copy: ContentSetCopy) => void
  onUseShared: (copy: ContentSetCopy) => void
  onUseSharedAll: () => void
  /** The editable fields of a Page's own content. */
  renderFields: (copy: ContentSetCopy) => ReactNode
}

const scopeOptions: ContentSetScope[] = ["one", "many"]

const scopeLabelKeys: Record<ContentSetScope, string> = {
  one: "messenger.messageTemplate.contentSets.scope.one",
  many: "messenger.messageTemplate.contentSets.scope.many",
}

const effectKeys: Record<ContentSetPageEffect, string> = {
  fill: "messenger.messageTemplate.contentSets.tags.fill",
  update: "messenger.messageTemplate.contentSets.tags.update",
  replaceSeparateEdits:
    "messenger.messageTemplate.contentSets.tags.replaceSeparateEdits",
  unchanged: "messenger.messageTemplate.contentSets.tags.unchanged",
}

const editLabelKeys = {
  editCustom: "messenger.messageTemplate.contentSets.pages.editCustom",
  editOwn: "messenger.messageTemplate.contentSets.pages.editOwn",
  collapse: "messenger.messageTemplate.contentSets.pages.collapse",
}

const filterOptions: PageFilter[] = ["all", "shared", "custom", "incompatible"]

const filterLabelKeys: Record<PageFilter, string> = {
  all: "messenger.messageTemplate.contentSets.pages.filters.all",
  shared: "messenger.messageTemplate.contentSets.pages.filters.shared",
  custom: "messenger.messageTemplate.contentSets.pages.filters.custom",
  incompatible:
    "messenger.messageTemplate.contentSets.pages.filters.incompatible",
}

/** An icon-only button that names itself for screen readers and in a tooltip. */
function IconAction(props: {
  label: string
  icon: ReactNode
  onClick: () => void
  expanded?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-expanded={props.expanded}
            aria-label={props.label}
            onClick={props.onClick}
            size="icon"
            type="button"
            variant="ghost"
          >
            {props.icon}
          </Button>
        }
      />
      <TooltipContent>{props.label}</TooltipContent>
    </Tooltip>
  )
}

/** The text of the Nội dung column: why a Page is out, its own values, or "shared". */
function useContentSummary(props: {
  copy: ContentSetCopy
  list: ContentSetsPageListProps
  lacksRenamedSet: boolean
  own: ContentSetValues | undefined
}): string {
  const t = useTranslations()
  const { copy, list, lacksRenamedSet, own } = props
  if (!copy.compatible) {
    return t("messenger.messageTemplate.contentSets.pages.differentFields")
  }
  if (lacksRenamedSet) {
    return t("messenger.messageTemplate.contentSets.pages.lacksSet", {
      name: list.renameFrom ?? "",
    })
  }
  if (own) {
    return list.keys
      .map((key) => own[key])
      .filter((value) => value?.trim())
      .join(" · ")
  }
  return t("messenger.messageTemplate.contentSets.pages.shared")
}

function PageRow(props: {
  copy: ContentSetCopy
  list: ContentSetsPageListProps
  checked: boolean
  open: boolean
  onToggle: () => void
}) {
  const { copy, list, checked, open, onToggle } = props
  const t = useTranslations()
  const checkboxId = useId()
  const isAnchor = copy.templateId === list.anchorId
  const own = list.customValues.get(copy.templateId)
  const isCustom = own !== undefined
  const lacksRenamedSet =
    Boolean(list.renameFrom) && !setNamed(copy, list.renameFrom ?? "")
  const disabled = !copy.compatible || lacksRenamedSet
  const content = useContentSummary({ copy, list, lacksRenamedSet, own })

  let tag = t(
    effectKeys[
      effectOn({ copy, name: list.setName, start: list.start, next: list.next })
    ],
  )
  if (disabled) {
    tag = t("messenger.messageTemplate.contentSets.tags.incompatible")
  } else if (isCustom) {
    tag = t("messenger.messageTemplate.contentSets.tags.custom")
  } else if (copy.status === "PENDING") {
    tag = t("messenger.messageTemplate.contentSets.tags.pending")
  }
  const movesDefault =
    !(disabled || isAnchor) &&
    checked &&
    movesDefaultOn({
      copy,
      name: list.setName,
      makesDefault: list.makesDefault,
    })

  let editLabelKey = editLabelKeys.editCustom
  if (isCustom) {
    editLabelKey = open ? editLabelKeys.collapse : editLabelKeys.editOwn
  }

  return (
    <>
      <TableRow className={cn(disabled && "bg-muted/50 opacity-70")}>
        <TableCell className="w-8">
          <Checkbox
            aria-label={copy.pageName}
            checked={checked && !disabled}
            disabled={disabled || isAnchor}
            id={checkboxId}
            onCheckedChange={onToggle}
          />
        </TableCell>
        <TableCell className="max-w-48">
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            {isCustom && (
              <PencilIcon
                aria-label={t(
                  "messenger.messageTemplate.contentSets.pages.customIcon",
                )}
                className="size-4 shrink-0 text-violet-600"
                role="img"
              />
            )}
            <TruncatedText
              text={`${copy.pageName}${isAnchor ? ` ${t("messenger.messageTemplate.contentSets.pages.thisPage")}` : ""}`}
            />
          </span>
        </TableCell>
        <TableCell className="max-w-64 text-muted-foreground">
          <TruncatedText text={content || "–"} />
        </TableCell>
        <TableCell>
          <span className="flex flex-wrap gap-1">
            <Badge variant="outline">{tag}</Badge>
            {movesDefault && (
              <Badge variant="outline">
                {t("messenger.messageTemplate.contentSets.tags.becomesDefault")}
              </Badge>
            )}
          </span>
        </TableCell>
        <TableCell>
          <span className="flex justify-end gap-1">
            {!(disabled || isAnchor) && (
              <IconAction
                expanded={isCustom ? open : undefined}
                icon={<PencilIcon />}
                label={t(editLabelKey)}
                onClick={() => list.onEdit(copy)}
              />
            )}
            {isCustom && (
              <IconAction
                icon={<RotateCcwIcon />}
                label={t(
                  "messenger.messageTemplate.contentSets.pages.useShared",
                )}
                onClick={() => list.onUseShared(copy)}
              />
            )}
          </span>
        </TableCell>
      </TableRow>
      {open && isCustom && (
        <TableRow className="hover:bg-transparent">
          <TableCell />
          <TableCell className="whitespace-normal" colSpan={4}>
            <div className="flex flex-col gap-2 rounded-lg border border-violet-200 bg-violet-50 p-3 dark:border-violet-900 dark:bg-violet-950/30">
              <p className="font-semibold text-violet-800 text-xs dark:text-violet-200">
                {t("messenger.messageTemplate.contentSets.pages.customPanel", {
                  page: copy.pageName,
                })}
              </p>
              {list.renderFields(copy)}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  )
}

/** The scope choice and, for "Nhiều Trang", the table of Pages with their content and status. */
export function ContentSetsPageList(props: ContentSetsPageListProps) {
  const {
    anchorId,
    scope,
    onScopeChange,
    usable,
    incompatible,
    selected,
    onSelectedChange,
    renameFrom,
    customValues,
    openId,
  } = props
  const t = useTranslations()
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState<PageFilter>("all")
  const scopeId = useId()
  const selectAllId = useId()
  const customCount = usable.filter((copy) =>
    customValues.has(copy.templateId),
  ).length
  const counts: Record<PageFilter, number> = {
    all: usable.length + incompatible.length,
    shared: usable.length - customCount,
    custom: customCount,
    incompatible: incompatible.length,
  }
  const rows = useMemo(() => {
    const inFilter = (copy: ContentSetCopy) => {
      if (filter === "all") {
        return true
      }
      if (filter === "incompatible") {
        return !copy.compatible
      }
      return (
        copy.compatible &&
        customValues.has(copy.templateId) === (filter === "custom")
      )
    }
    return [...usable, ...incompatible].filter(
      (copy) =>
        copy.pageName.toLowerCase().includes(search.trim().toLowerCase()) &&
        inFilter(copy),
    )
  }, [usable, incompatible, search, filter, customValues])
  const selectable = usable.filter(
    (copy) => !renameFrom || setNamed(copy, renameFrom),
  )
  const allSelected = selectable.every((copy) => selected.has(copy.templateId))
  const anchor = usable.find((copy) => copy.templateId === anchorId)

  const toggle = (templateId: string) => {
    const next = new Set(selected)
    if (!next.delete(templateId)) {
      next.add(templateId)
    }
    onSelectedChange(next)
  }

  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-semibold text-sm">
        {t("messenger.messageTemplate.contentSets.scopeTitle")}
      </h3>
      <RadioGroup
        aria-label={t("messenger.messageTemplate.contentSets.scopeTitle")}
        className="sm:grid-cols-2"
        onValueChange={(value) => onScopeChange(value as ContentSetScope)}
        value={scope}
      >
        {scopeOptions.map((option) => (
          <Label
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal",
              scope === option && "border-primary bg-primary/5",
            )}
            htmlFor={`${scopeId}-${option}`}
            key={option}
          >
            <RadioGroupItem
              className="mt-1"
              id={`${scopeId}-${option}`}
              value={option}
            />
            <span>
              <span className="block font-medium text-sm">
                {t(scopeLabelKeys[option])}
              </span>
              <span className="block text-muted-foreground text-xs">
                {option === "one"
                  ? (anchor?.pageName ?? "")
                  : t("messenger.messageTemplate.contentSets.scope.manySub", {
                      count: usable.length,
                    })}
              </span>
            </span>
          </Label>
        ))}
      </RadioGroup>

      {scope === "many" && (
        <div className="rounded-lg border">
          <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center sm:justify-between">
            <Label className="font-normal" htmlFor={selectAllId}>
              <Checkbox
                checked={allSelected}
                id={selectAllId}
                onCheckedChange={(checked) =>
                  onSelectedChange(
                    checked
                      ? new Set(selectable.map((copy) => copy.templateId))
                      : new Set([anchorId]),
                  )
                }
              />
              {t("messenger.messageTemplate.contentSets.pages.selectAll", {
                count: selectable.length,
              })}
            </Label>
            <Button
              disabled={customCount === 0}
              onClick={props.onUseSharedAll}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("messenger.messageTemplate.contentSets.pages.resetAll")}
            </Button>
            <Input
              aria-label={t(
                "messenger.messageTemplate.contentSets.pages.search",
              )}
              className="sm:w-56"
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t(
                "messenger.messageTemplate.contentSets.pages.search",
              )}
              value={search}
            />
          </div>
          <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 border-b p-3">
            <legend className="sr-only">
              {t("messenger.messageTemplate.contentSets.pages.filterGroup")}
            </legend>
            {filterOptions.map((option) => (
              <Button
                aria-pressed={filter === option}
                key={option}
                onClick={() => setFilter(option)}
                size="sm"
                type="button"
                variant={filter === option ? "default" : "outline"}
              >
                {t(filterLabelKeys[option], { count: counts[option] })}
              </Button>
            ))}
          </fieldset>
          {rows.length === 0 ? (
            <p className="p-4 text-center text-muted-foreground text-sm">
              {t("messenger.messageTemplate.contentSets.pages.noMatch")}
            </p>
          ) : (
            <div className="max-h-[32rem] overflow-auto">
              <Table className="min-w-[680px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>
                      {t(
                        "messenger.messageTemplate.contentSets.pages.columnPage",
                      )}
                    </TableHead>
                    <TableHead>
                      {t(
                        "messenger.messageTemplate.contentSets.pages.columnContent",
                      )}
                    </TableHead>
                    <TableHead>
                      {t(
                        "messenger.messageTemplate.contentSets.pages.columnStatus",
                      )}
                    </TableHead>
                    <TableHead className="text-right">
                      {t(
                        "messenger.messageTemplate.contentSets.pages.columnActions",
                      )}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((copy) => (
                    <PageRow
                      checked={selected.has(copy.templateId)}
                      copy={copy}
                      key={copy.templateId}
                      list={props}
                      onToggle={() => toggle(copy.templateId)}
                      open={openId === copy.templateId}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
