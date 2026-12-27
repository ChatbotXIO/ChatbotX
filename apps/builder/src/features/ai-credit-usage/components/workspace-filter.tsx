"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Command,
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
import { useInfiniteQuery } from "@tanstack/react-query"
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"

export function AiCreditWorkspaceFilter({
  value,
  onChange,
}: {
  value?: string
  onChange: (value?: string) => void
}) {
  const t = useTranslations()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [searchText, setSearchText] = useState("")
  const [picked, setPicked] = useState<{
    workspaceId: string
    workspaceName: string | null
  }>()
  const search = useDebouncedValue(searchText.trim(), 250)
  const query = useInfiniteQuery({
    ...orpc.aiCreditUsageAPI.listWorkspaces.infiniteOptions({
      initialPageParam: undefined as string | undefined,
      input: (cursor: string | undefined) => ({
        search: search || undefined,
        cursor,
      }),
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
    enabled: open,
    staleTime: 0,
  })
  const rows = query.isError
    ? []
    : (query.data?.pages.flatMap((page) => page.rows) ?? [])
  const label = (row: { workspaceId: string; workspaceName: string | null }) =>
    row.workspaceName ??
    `${t("aiCreditUsage.unavailableWorkspace")} (${row.workspaceId})`
  const current =
    rows.find((row) => row.workspaceId === value) ??
    (picked?.workspaceId === value ? picked : undefined)
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{t("aiCreditUsage.workspace")}</Label>
      <Popover
        onOpenChange={(next) => {
          setOpen(next)
          if (next) {
            setSearchText("")
          }
        }}
        open={open}
      >
        <PopoverTrigger
          render={
            <Button
              aria-expanded={open}
              className="w-full min-w-0 justify-between font-normal"
              id={id}
              role="combobox"
              type="button"
              variant="outline"
            />
          }
        >
          <span className="truncate">
            {current ? label(current) : (value ?? t("aiCreditUsage.all"))}
          </span>
          <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[var(--anchor-width)] min-w-64 max-w-[calc(100vw-2rem)] p-0"
        >
          <Command shouldFilter={false}>
            <CommandInput
              aria-label={t("actions.search")}
              onValueChange={setSearchText}
              placeholder={t("fields.search.placeholder")}
              value={searchText}
            />
            <CommandList aria-label={t("aiCreditUsage.workspace")}>
              <CommandItem
                onSelect={() => {
                  onChange(undefined)
                  setPicked(undefined)
                  setOpen(false)
                }}
                value="all"
              >
                <CheckIcon className={value ? "invisible size-4" : "size-4"} />
                {t("aiCreditUsage.all")}
              </CommandItem>
              {rows.map((row) => (
                <CommandItem
                  key={row.workspaceId}
                  onSelect={() => {
                    setPicked(row)
                    onChange(row.workspaceId)
                    setOpen(false)
                  }}
                  value={row.workspaceId}
                >
                  <CheckIcon
                    className={
                      value === row.workspaceId ? "size-4" : "invisible size-4"
                    }
                  />
                  <span
                    className="min-w-0 whitespace-normal break-words"
                    title={label(row)}
                  >
                    {label(row)}
                  </span>
                </CommandItem>
              ))}
              {query.isFetching && (
                <p className="p-3 text-muted-foreground text-xs" role="status">
                  {t("aiCreditUsage.loading")}
                </p>
              )}
              {query.isError && (
                <div className="p-3 text-destructive text-xs" role="alert">
                  {t("aiCreditUsage.loadError")}
                  <Button
                    onClick={() => query.refetch()}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("actions.retry")}
                  </Button>
                </div>
              )}
              {!(query.isFetching || query.isError) && rows.length === 0 && (
                <p className="p-3 text-muted-foreground text-xs" role="status">
                  {t("fields.noResults.label")}
                </p>
              )}
            </CommandList>
            {!query.isError && query.hasNextPage && (
              <Button
                disabled={query.isFetchingNextPage}
                onClick={() => query.fetchNextPage()}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("actions.loadMore")}
              </Button>
            )}
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
