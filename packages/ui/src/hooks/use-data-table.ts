"use client"

import {
  type ColumnFiltersState,
  getCoreRowModel,
  getFacetedMinMaxValues,
  getFacetedRowModel,
  getFacetedUniqueValues,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type PaginationState,
  type RowSelectionState,
  type SortingState,
  type TableOptions,
  type TableState,
  type Updater,
  useReactTable,
  type VisibilityState,
} from "@tanstack/react-table"
import {
  type Parser,
  parseAsArrayOf,
  parseAsInteger,
  parseAsString,
  type UseQueryStateOptions,
  useQueryState,
  useQueryStates,
} from "nuqs"
import * as React from "react"

import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { getSortingStateParser } from "@chatbotx.io/ui/lib/parsers"
import type {
  ExtendedColumnSort,
  FilterVariant,
} from "@chatbotx.io/ui/types/data-table"

const PAGE_KEY = "page"
const PER_PAGE_KEY = "perPage"
const SORT_KEY = "sort"
const ARRAY_SEPARATOR = ","
const DEBOUNCE_MS = 300
const THROTTLE_MS = 50

interface UseDataTableProps<TData>
  extends Omit<
      TableOptions<TData>,
      | "state"
      | "pageCount"
      | "getCoreRowModel"
      | "manualFiltering"
      | "manualPagination"
    >,
    Required<Pick<TableOptions<TData>, "pageCount">> {
  initialState?: Omit<Partial<TableState>, "sorting"> & {
    sorting?: ExtendedColumnSort<TData>[]
  }
  history?: "push" | "replace"
  debounceMs?: number
  throttleMs?: number
  clearOnDefault?: boolean
  enableAdvancedFilter?: boolean
  scroll?: boolean
  shallow?: boolean
  startTransition?: React.TransitionStartFunction
}

// TanStack derives the id this way, but only on the built table's columns.
function getColumnId<TData>(
  column: UseDataTableProps<TData>["columns"][number],
) {
  if (column.id) return column.id

  return "accessorKey" in column
    ? String(column.accessorKey).replaceAll(".", "_")
    : undefined
}

function getColumnFilterKey<TData>(
  column: UseDataTableProps<TData>["columns"][number],
) {
  return column.meta?.filterKey ?? getColumnId(column) ?? ""
}

// The range slider takes numbers only; anything else it treats as unset.
function decodeRange(value: string) {
  const parts = value.split(ARRAY_SEPARATOR)
  const isNumeric = parts.every(
    (part) => part.trim() !== "" && Number.isFinite(Number(part)),
  )

  return isNumeric ? parts.map(Number) : parts
}

// Turns a URL value into the shape the variant's filter control reads.
function decodeFilterValue(value: string | string[], variant?: FilterVariant) {
  // A list comes from an options column, or was just set by a filter control.
  if (Array.isArray(value)) return value

  switch (variant) {
    case "text":
    case "number":
      return value
    case "range":
      return decodeRange(value)
    case "dateRange":
      return value.split(ARRAY_SEPARATOR)
    default:
      return [value]
  }
}

// Filter changes waiting for the debounced URL write.
type FilterDraft = {
  // The URL filters the draft was made on.
  urlSnapshot: string
  filters: ColumnFiltersState
  // Every active filter plus null for removed ones; other URL keys are left alone.
  updates: Record<string, string | string[] | null>
}

export function useDataTable<TData>(props: UseDataTableProps<TData>) {
  const {
    columns,
    pageCount = -1,
    initialState,
    history = "replace",
    debounceMs = DEBOUNCE_MS,
    throttleMs = THROTTLE_MS,
    clearOnDefault = false,
    enableAdvancedFilter = false,
    scroll = false,
    shallow = true,
    startTransition,
    ...tableProps
  } = props

  const queryStateOptions = React.useMemo<
    Omit<UseQueryStateOptions<string>, "parse">
  >(
    () => ({
      history,
      scroll,
      shallow,
      throttleMs,
      debounceMs,
      clearOnDefault,
      startTransition,
    }),
    [
      history,
      scroll,
      shallow,
      throttleMs,
      debounceMs,
      clearOnDefault,
      startTransition,
    ],
  )

  const [rowSelection, setRowSelection] = React.useState<RowSelectionState>(
    initialState?.rowSelection ?? {},
  )
  const [columnVisibility, setColumnVisibility] =
    React.useState<VisibilityState>(initialState?.columnVisibility ?? {})

  const [page, setPage] = useQueryState(
    PAGE_KEY,
    parseAsInteger.withOptions(queryStateOptions).withDefault(1),
  )
  const [perPage, setPerPage] = useQueryState(
    PER_PAGE_KEY,
    parseAsInteger
      .withOptions(queryStateOptions)
      .withDefault(initialState?.pagination?.pageSize ?? 10),
  )

  const pagination: PaginationState = React.useMemo(() => {
    return {
      pageIndex: page - 1, // zero-based index -> one-based index
      pageSize: perPage,
    }
  }, [page, perPage])

  const onPaginationChange = React.useCallback(
    (updaterOrValue: Updater<PaginationState>) => {
      if (typeof updaterOrValue === "function") {
        const newPagination = updaterOrValue(pagination)
        void setPage(newPagination.pageIndex + 1)
        void setPerPage(newPagination.pageSize)
      } else {
        void setPage(updaterOrValue.pageIndex + 1)
        void setPerPage(updaterOrValue.pageSize)
      }
    },
    [pagination, setPage, setPerPage],
  )

  const columnIds = React.useMemo(() => {
    return new Set(columns.map(getColumnId).filter(Boolean) as string[])
  }, [columns])

  const [sorting, setSorting] = useQueryState(
    SORT_KEY,
    getSortingStateParser<TData>(columnIds)
      .withOptions(queryStateOptions)
      .withDefault(initialState?.sorting ?? []),
  )

  const onSortingChange = React.useCallback(
    (updaterOrValue: Updater<SortingState>) => {
      if (typeof updaterOrValue === "function") {
        const newSorting = updaterOrValue(sorting)
        setSorting(newSorting as ExtendedColumnSort<TData>[])
      } else {
        setSorting(updaterOrValue as ExtendedColumnSort<TData>[])
      }
    },
    [sorting, setSorting],
  )

  const filterableColumns = React.useMemo(() => {
    if (enableAdvancedFilter) return []

    return columns.filter((column) => column.enableColumnFilter)
  }, [columns, enableAdvancedFilter])

  const filterParsers = React.useMemo(() => {
    if (enableAdvancedFilter) return {}

    return filterableColumns.reduce<
      Record<string, Parser<string> | Parser<string[]>>
    >((acc, column) => {
      const filterKey = getColumnFilterKey(column)

      if (column.meta?.options) {
        acc[filterKey] = parseAsArrayOf(
          parseAsString,
          ARRAY_SEPARATOR,
        ).withOptions(queryStateOptions)
      } else {
        acc[filterKey] = parseAsString.withOptions(queryStateOptions)
      }
      return acc
    }, {})
  }, [filterableColumns, queryStateOptions, enableAdvancedFilter])

  const [filterValues, setFilterValues] = useQueryStates(filterParsers)

  const urlFilters: ColumnFiltersState = React.useMemo(() => {
    if (enableAdvancedFilter) return []

    const columnsByFilterKey = new Map(
      filterableColumns.map((column) => [getColumnFilterKey(column), column]),
    )

    return Object.entries(filterValues).reduce<ColumnFiltersState>(
      (filters, [key, value]) => {
        if (value !== null) {
          const column = columnsByFilterKey.get(key)
          const id = column && getColumnId(column)
          if (!id) return filters

          filters.push({
            id,
            value: decodeFilterValue(value, column.meta?.variant),
          })
        }
        return filters
      },
      [],
    )
  }, [filterValues, filterableColumns, enableAdvancedFilter])

  const urlSnapshot = JSON.stringify(filterValues)
  const [draft, setDraft] = React.useState<FilterDraft | null>(null)
  const pendingDraft = draft?.urlSnapshot === urlSnapshot ? draft : null
  // The URL changed under a pending write: it wins, even if it later changes back.
  if (draft && !pendingDraft) setDraft(null)

  const columnFilters = pendingDraft?.filters ?? urlFilters

  const debouncedSetFilterValues = useDebouncedCallback(() => {
    if (!pendingDraft) return

    void setPage(1)
    void setFilterValues(pendingDraft.updates)
    setDraft(null)
  }, debounceMs)

  const onColumnFiltersChange = React.useCallback(
    (updaterOrValue: Updater<ColumnFiltersState>) => {
      if (enableAdvancedFilter) return

      const getFilterKey = (columnId: string) => {
        const column = filterableColumns.find(
          (filterableColumn) => getColumnId(filterableColumn) === columnId,
        )
        return column && getColumnFilterKey(column)
      }

      setDraft((current) => {
        // The debounce keeps only its last call, so updates pile up in the draft.
        const pending = current?.urlSnapshot === urlSnapshot ? current : null
        const prev = pending?.filters ?? urlFilters
        const next =
          typeof updaterOrValue === "function"
            ? updaterOrValue(prev)
            : updaterOrValue

        const updates: FilterDraft["updates"] = { ...pending?.updates }
        for (const filter of next) {
          const key = getFilterKey(filter.id)
          if (key) {
            updates[key] = filter.value as string | string[]
          }
        }

        for (const prevFilter of prev) {
          if (!next.some((filter) => filter.id === prevFilter.id)) {
            updates[getFilterKey(prevFilter.id) ?? prevFilter.id] = null
          }
        }

        return { urlSnapshot, filters: next, updates }
      })
      debouncedSetFilterValues()
    },
    [
      debouncedSetFilterValues,
      filterableColumns,
      enableAdvancedFilter,
      urlFilters,
      urlSnapshot,
    ],
  )

  const table = useReactTable({
    ...tableProps,
    columns,
    initialState,
    pageCount,
    state: {
      pagination,
      sorting,
      columnVisibility,
      rowSelection,
      columnFilters,
    },
    defaultColumn: {
      ...tableProps.defaultColumn,
      enableColumnFilter: false,
    },
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    onPaginationChange,
    onSortingChange,
    onColumnFiltersChange,
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
    getFacetedMinMaxValues: getFacetedMinMaxValues(),
    manualPagination: true,
    // Server-side sorting by default; a client-sorted table opts out.
    manualSorting: tableProps.manualSorting ?? true,
    manualFiltering: true,
  })

  return { table, shallow, debounceMs, throttleMs }
}
