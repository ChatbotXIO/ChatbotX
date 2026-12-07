"use client"

import type { RuleOptionKind } from "@chatbotx.io/business/ads-conversion/rule-options"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@chatbotx.io/ui/components/ui/command"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { Check, ChevronsUpDown, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useRuleOptions, useRuleTriggerLabels } from "../hooks/use-sources"

const SEARCH_DEBOUNCE_MS = 300

type RuleOptionsPickerProps = {
  kind: RuleOptionKind
  label: string
  placeholder: string
  emptyText: string
  /** The ids chosen so far. */
  value: string[]
  onChange: (ids: string[]) => void
  /** Templates belong to one destination. */
  template?: { channel: "whatsapp" | "messenger"; integrationId: string }
  disabled?: boolean
}

/** The trigger a set of ids of one kind stands for, to read their names with the one labels read the rule list uses. */
const triggerOf = (kind: RuleOptionKind, ids: string[]) => {
  if (kind === "tags") {
    return { type: "tagApplied" as const, tagIds: ids }
  }
  if (kind === "keywords") {
    return { type: "keywordMatched" as const, automatedResponseIds: ids }
  }
  return { type: "templateSent" as const, templateIds: ids }
}

/**
 * Picks the tags, keyword rules or templates a rule fires on. The list is a
 * server search of what the member types (never a list cut at the first 50), and
 * the chosen ones are named by id, so a rule that points at something outside
 * the current search still shows its names.
 */
export function RuleOptionsPicker({
  kind,
  label,
  placeholder,
  emptyText,
  value,
  onChange,
  template,
  disabled,
}: RuleOptionsPickerProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const [keyword, setKeyword] = useState("")
  const search = useDebouncedValue(keyword.trim(), SEARCH_DEBOUNCE_MS)
  const options = useRuleOptions({ kind, search, template }, open)
  const known = useRuleTriggerLabels([triggerOf(kind, value)])
  const [picked, setPicked] = useState<Record<string, string>>({})
  const labelId = useId()
  const nameOf = (id: string): string =>
    picked[id] ??
    known.data?.[kind].find((candidate) => candidate.id === id)?.name ??
    id

  const toggle = (id: string, name: string) => {
    setPicked((current) => ({ ...current, [id]: name }))
    onChange(
      value.includes(id)
        ? value.filter((chosen) => chosen !== id)
        : [...value, id],
    )
  }

  return (
    <div className="grid min-w-72 flex-1 gap-2">
      <Label id={labelId}>{label}</Label>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          render={
            <Button
              aria-labelledby={labelId}
              className="w-full justify-between font-normal"
              disabled={disabled}
              type="button"
              variant="outline"
            >
              <span className="truncate text-muted-foreground">
                {placeholder}
              </span>
              <ChevronsUpDown className="ms-2 size-4 shrink-0 opacity-50" />
            </Button>
          }
        />
        <PopoverContent align="start" className="w-(--anchor-width) p-0">
          <Command shouldFilter={false}>
            <CommandInput
              onValueChange={setKeyword}
              placeholder={t("actions.search")}
              value={keyword}
            />
            <CommandList>
              {options.isError ? (
                <div
                  className="flex flex-col items-center gap-2 p-4 text-center text-sm"
                  role="alert"
                >
                  <p className="text-muted-foreground">
                    {t("conversions.error.loadFailed")}
                  </p>
                  <Button
                    onClick={() => options.refetch()}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("actions.retry")}
                  </Button>
                </div>
              ) : (
                <CommandEmpty>
                  {options.isPending ? t("actions.loading") : emptyText}
                </CommandEmpty>
              )}
              <CommandGroup>
                {(options.data?.data ?? []).map((option) => (
                  <CommandItem
                    key={option.id}
                    onSelect={() => toggle(option.id, option.name)}
                    value={option.id}
                  >
                    <span className="flex-1 truncate">{option.name}</span>
                    <Check
                      className={
                        value.includes(option.id)
                          ? "ms-auto size-4 opacity-100"
                          : "ms-auto size-4 opacity-0"
                      }
                    />
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((id) => (
            <li key={id}>
              <Badge className="gap-1 pe-1" variant="secondary">
                <span className="max-w-56 truncate">{nameOf(id)}</span>
                <button
                  aria-label={t("actions.remove")}
                  className="rounded-full p-0.5 hover:bg-background/60"
                  disabled={disabled}
                  onClick={() =>
                    onChange(value.filter((other) => other !== id))
                  }
                  type="button"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
