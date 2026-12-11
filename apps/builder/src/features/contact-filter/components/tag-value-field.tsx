"use client"

import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
import type { SelectOption } from "@chatbotx.io/ui/components/form/select-field"
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react"
import { useWatch } from "react-hook-form"
import {
  COMPOSER_TAG_SEARCH_DEBOUNCE_MS,
  nextTagPageParam,
} from "@/features/messages/lib/composer-tag-grid"
import { TAG_OPTIONS_MAX_PER_PAGE } from "@/features/tags/schema/query"
import { useWorkspaceId } from "@/hooks/routing"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"

type TagValueFieldProps = {
  /** Names of the tags already chosen, so they render even off the loaded pages. */
  selectedOptions?: SelectOption[]
}

const toSelectedValues = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string")
  }
  return typeof value === "string" && value ? [value] : []
}

/** First occurrence wins, so already-chosen tags keep their label. */
const mergeOptions = (...groups: SelectOption[][]): SelectOption[] => {
  const seen = new Set<string>()
  return groups.flat().filter((option) => {
    if (seen.has(option.value)) {
      return false
    }
    seen.add(option.value)
    return true
  })
}

/**
 * Tag picker for the contact filter. Tags are searched on the server and
 * loaded a page at a time as the list scrolls: the full tag list endpoint caps
 * a page at 50, so a workspace with more tags could not pick the rest.
 */
export const TagValueField = ({ selectedOptions = [] }: TagValueFieldProps) => {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const [searchInput, setSearchInput] = useState("")
  const search = useDebouncedValue(
    searchInput.trim(),
    COMPOSER_TAG_SEARCH_DEBOUNCE_MS,
  )
  // Every tag this field has shown, so a tag picked from one search keeps its
  // chip after the search changes (the new pages may not contain it).
  const knownOptions = useRef(new Map<string, SelectOption>())
  const selectedValues = toSelectedValues(useWatch({ name: "value" }))

  const query = useInfiniteQuery({
    ...orpc.tagsAPI.privateListWorkspaceTagOptionsAPI.infiniteOptions({
      getNextPageParam: nextTagPageParam,
      initialPageParam: 1,
      input: (page: number) => ({
        name: search || undefined,
        page,
        perPage: TAG_OPTIONS_MAX_PER_PAGE,
        workspaceId: workspaceId ?? "",
      }),
    }),
    enabled: Boolean(workspaceId),
    // Keep the list on screen while a new search loads.
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  })
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query

  const loadedOptions = useMemo(
    () =>
      (query.data?.pages ?? []).flatMap((page) =>
        page.data.map((tag) => ({ label: tag.name, value: tag.id })),
      ),
    [query.data],
  )

  const selectedKey = selectedValues.join(",")
  const options = useMemo(() => {
    for (const option of loadedOptions) {
      knownOptions.current.set(option.value, option)
    }
    const selected = (selectedKey ? selectedKey.split(",") : []).flatMap(
      (value) => {
        const known = knownOptions.current.get(value)
        return known ? [known] : []
      },
    )
    return mergeOptions(selectedOptions, selected, loadedOptions)
  }, [loadedOptions, selectedKey, selectedOptions])

  const onReachEnd = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) {
      fetchNextPage()
    }
  }, [fetchNextPage, hasNextPage, isFetchingNextPage])

  let emptyIndicator: ReactNode
  let statusIndicator: ReactNode
  if (query.isError) {
    statusIndicator = (
      <div className="px-2 py-1.5 text-center">
        <button
          className="text-sm underline"
          onClick={() => query.refetch()}
          type="button"
        >
          {t("states.error")}: {t("actions.retry")}
        </button>
      </div>
    )
    emptyIndicator = statusIndicator
  } else if (query.isFetching && !isFetchingNextPage) {
    emptyIndicator = t("actions.loading")
  } else if (isFetchingNextPage) {
    statusIndicator = (
      <div className="px-2 py-1.5 text-center text-muted-foreground text-sm">
        {t("actions.loading")}
      </div>
    )
  }

  return (
    <MultiSelectField
      emptyIndicator={emptyIndicator}
      hideSelectAll
      name="value"
      onReachEnd={onReachEnd}
      onSearchValueChange={setSearchInput}
      options={options}
      serverSearch
      statusIndicator={statusIndicator}
    />
  )
}
