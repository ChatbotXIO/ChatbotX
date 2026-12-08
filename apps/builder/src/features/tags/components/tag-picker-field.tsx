"use client"

import { FormFieldWrapper } from "@chatbotx.io/ui/components/form/field-wrapper"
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
} from "@tanstack/react-query"
import { Check, ChevronsUpDown, Loader2Icon, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { FieldPath, FieldValues } from "react-hook-form"
import {
  COMPOSER_TAG_SEARCH_DEBOUNCE_MS,
  nextTagPageParam,
} from "@/features/messages/lib/composer-tag-grid"
import { useWorkspaceId } from "@/hooks/routing"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"
import { TAG_OPTIONS_MAX_PER_PAGE } from "../schema/query"

const chunk = <T,>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

/**
 * Tags of the workspace matching what the agent typed, a page at a time from
 * the server-side search (names only, no contact counts). Reading every tag
 * into the page is not possible: the list endpoint caps a page at 50, and a
 * workspace can hold thousands of tags (one `ad_id.*` label per ad).
 */
const useTagSearch = (open: boolean) => {
  const workspaceId = useWorkspaceId()
  const [keyword, setKeyword] = useState("")
  const search = useDebouncedValue(
    keyword.trim(),
    COMPOSER_TAG_SEARCH_DEBOUNCE_MS,
  )

  const query = useInfiniteQuery({
    ...orpc.tagsAPI.privateListWorkspaceTagOptionsAPI.infiniteOptions({
      getNextPageParam: nextTagPageParam,
      initialPageParam: 1,
      input: (page: number) => ({
        name: search || undefined,
        page,
        perPage: TAG_OPTIONS_MAX_PER_PAGE,
        workspaceId,
      }),
    }),
    enabled: open && Boolean(workspaceId),
    // Keep the list on screen while a new search loads.
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  })

  return {
    keyword,
    setKeyword,
    query,
    options: (query.data?.pages ?? []).flatMap((page) => page.data),
  }
}

/**
 * Names of the tags already chosen, which may not be on the page the search
 * shows. A tag that was deleted keeps its id on screen rather than vanishing.
 */
const useTagNames = (ids: readonly string[]): Map<string, string> => {
  const workspaceId = useWorkspaceId()
  const results = useQueries({
    queries: chunk(ids, TAG_OPTIONS_MAX_PER_PAGE).map((idsChunk) =>
      orpc.tagsAPI.privateListWorkspaceTagOptionsAPI.queryOptions({
        input: {
          ids: idsChunk,
          page: 1,
          perPage: TAG_OPTIONS_MAX_PER_PAGE,
          workspaceId,
        },
        enabled: Boolean(workspaceId),
        refetchOnWindowFocus: false,
      }),
    ),
  })

  return new Map(
    results.flatMap((result) =>
      (result.data?.data ?? []).map((tag) => [tag.id, tag.name] as const),
    ),
  )
}

const TagList = ({
  isSelected,
  onSelect,
  open,
  search,
}: {
  isSelected: (id: string) => boolean
  onSelect: (id: string) => void
  open: boolean
  search: ReturnType<typeof useTagSearch>
}) => {
  const t = useTranslations()
  const { query, options, keyword, setKeyword } = search

  return (
    // The server already filtered: cmdk must not filter the page again.
    <Command shouldFilter={false}>
      <CommandInput
        onValueChange={setKeyword}
        placeholder={t("composerTags.searchPlaceholder")}
        value={keyword}
      />
      <CommandList>
        {query.isError ? (
          <div className="space-y-2 p-4 text-center text-xs">
            <p className="text-destructive">{t("composerTags.loadError")}</p>
            <Button
              onClick={() => query.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.retry")}
            </Button>
          </div>
        ) : (
          <>
            <CommandEmpty>
              {open && query.isPending
                ? t("actions.loading")
                : t("actions.noRecordFound")}
            </CommandEmpty>
            <CommandGroup>
              {options.map((tag) => (
                <CommandItem
                  key={tag.id}
                  onSelect={() => onSelect(tag.id)}
                  value={tag.id}
                >
                  <span className="min-w-0 flex-1 truncate">{tag.name}</span>
                  <Check
                    aria-hidden
                    className={
                      isSelected(tag.id)
                        ? "size-4 opacity-100"
                        : "size-4 opacity-0"
                    }
                  />
                </CommandItem>
              ))}
              {query.hasNextPage ? (
                <CommandItem
                  className="justify-center text-muted-foreground"
                  disabled={query.isFetchingNextPage}
                  onSelect={() => query.fetchNextPage()}
                  value="__load-more"
                >
                  {query.isFetchingNextPage ? (
                    <Loader2Icon className="size-4 animate-spin" />
                  ) : (
                    t("composerTags.loadMore")
                  )}
                </CommandItem>
              ) : null}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </Command>
  )
}

type TagPickerFieldProps<T extends FieldValues> = {
  name: FieldPath<T>
  label?: string
  placeholder?: string
}

/** Picks one tag; the field holds its id. */
export function TagComboboxField<T extends FieldValues>({
  name,
  label,
  placeholder,
}: TagPickerFieldProps<T>) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const search = useTagSearch(open)

  return (
    <FormFieldWrapper<T> label={label} name={name}>
      {(field) => (
        <TagComboboxControl
          onChange={(id) => field.onChange(id as T[FieldPath<T>])}
          open={open}
          placeholder={placeholder ?? t("actions.pleaseSelect")}
          search={search}
          setOpen={setOpen}
          value={(field.value as string | undefined) || undefined}
        />
      )}
    </FormFieldWrapper>
  )
}

const TagComboboxControl = ({
  onChange,
  open,
  placeholder,
  search,
  setOpen,
  value,
}: {
  onChange: (id: string) => void
  open: boolean
  placeholder: string
  search: ReturnType<typeof useTagSearch>
  setOpen: (open: boolean) => void
  value: string | undefined
}) => {
  const names = useTagNames(value ? [value] : [])

  return (
    <Popover modal onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            className="w-full justify-between font-normal"
            role="combobox"
            type="button"
            variant="outline"
          >
            <span
              className={
                value
                  ? "min-w-0 truncate"
                  : "min-w-0 truncate text-muted-foreground"
              }
            >
              {value ? (names.get(value) ?? value) : placeholder}
            </span>
            <ChevronsUpDown
              aria-hidden
              className="ms-2 size-4 shrink-0 opacity-50"
            />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-[var(--anchor-width)] p-0">
        <TagList
          isSelected={(id) => id === value}
          onSelect={(id) => {
            onChange(id)
            setOpen(false)
          }}
          open={open}
          search={search}
        />
      </PopoverContent>
    </Popover>
  )
}

/** Picks any number of tags; the field holds their ids. */
export function TagMultiSelectField<T extends FieldValues>({
  name,
  label,
  placeholder,
}: TagPickerFieldProps<T>) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const search = useTagSearch(open)

  return (
    <FormFieldWrapper<T> label={label} name={name}>
      {(field) => (
        <TagMultiSelectControl
          onChange={(ids) => field.onChange(ids as T[FieldPath<T>])}
          open={open}
          placeholder={placeholder ?? t("actions.pleaseSelect")}
          search={search}
          setOpen={setOpen}
          value={(field.value as string[] | undefined) ?? []}
        />
      )}
    </FormFieldWrapper>
  )
}

const TagMultiSelectControl = ({
  onChange,
  open,
  placeholder,
  search,
  setOpen,
  value,
}: {
  onChange: (ids: string[]) => void
  open: boolean
  placeholder: string
  search: ReturnType<typeof useTagSearch>
  setOpen: (open: boolean) => void
  value: string[]
}) => {
  const t = useTranslations()
  const names = useTagNames(value)
  const toggle = (id: string) =>
    onChange(
      value.includes(id)
        ? value.filter((picked) => picked !== id)
        : [...value, id],
    )

  return (
    <div className="flex flex-col gap-2">
      <Popover modal onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          render={
            <Button
              className="w-full justify-between font-normal"
              role="combobox"
              type="button"
              variant="outline"
            >
              <span className="min-w-0 truncate text-muted-foreground">
                {placeholder}
              </span>
              <ChevronsUpDown
                aria-hidden
                className="ms-2 size-4 shrink-0 opacity-50"
              />
            </Button>
          }
        />
        <PopoverContent align="start" className="w-[var(--anchor-width)] p-0">
          <TagList
            isSelected={(id) => value.includes(id)}
            onSelect={toggle}
            open={open}
            search={search}
          />
        </PopoverContent>
      </Popover>

      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((id) => (
            <li className="min-w-0 max-w-full" key={id}>
              <Badge className="max-w-full gap-1.5 pe-1" variant="secondary">
                <span className="min-w-0 truncate">{names.get(id) ?? id}</span>
                <button
                  aria-label={t("actions.clear")}
                  className="rounded-sm opacity-70 hover:opacity-100"
                  onClick={() => toggle(id)}
                  type="button"
                >
                  <X aria-hidden className="size-3" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
