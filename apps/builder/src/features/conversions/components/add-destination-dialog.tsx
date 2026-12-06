"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useConversionDestinations } from "../hooks/use-conversions"
import { destinationKindOf } from "../lib/destination-status"
import { destinationKindLabelKey } from "../lib/event-display"
import { ConnectExplanation } from "./connect-explanation"
import { SectionError } from "./section-error"

const SEARCH_DEBOUNCE_MS = 300
const LIST_LIMIT = 30

/** Pick one destination that is not connected yet; the wizard opens at its first step. */
export function AddDestinationDialog({
  onPick,
  onClose,
}: {
  onPick: (destinationKey: string) => void
  onClose: () => void
}) {
  const t = useTranslations()
  const [search, setSearch] = useState("")
  const debounced = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS)
  const list = useConversionDestinations({
    classification: "notConnected",
    platform: "meta",
    search: debounced || undefined,
    sort: "adCustomers",
    limit: LIST_LIMIT,
  })
  const items = list.data?.pages.flatMap((page) => page.data) ?? []

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("conversions.destinations.add")}</DialogTitle>
          <DialogDescription>
            {t("conversions.destinations.addDescription")}
          </DialogDescription>
          <ConnectExplanation />
        </DialogHeader>
        <Input
          aria-label={t("conversions.destinations.search")}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("conversions.destinations.search")}
          value={search}
        />
        {list.isPending ? <Skeleton className="h-32 w-full" /> : null}
        {list.isError ? (
          <SectionError
            onRetry={() => list.refetch()}
            title={t("conversions.destinations.add")}
          />
        ) : null}
        {!(list.isPending || list.isError) && items.length === 0 ? (
          <p className="py-6 text-center text-muted-foreground text-sm">
            {t("conversions.destinations.addEmpty")}
          </p>
        ) : null}
        <ul className="flex flex-col divide-y">
          {items.map((item) => {
            const kind = destinationKindOf(item)
            return (
              <li key={item.destinationKey}>
                <button
                  className="flex w-full items-center justify-between gap-3 px-1 py-3 text-start hover:bg-muted"
                  onClick={() => onPick(item.destinationKey)}
                  type="button"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{item.name}</span>
                    <span className="text-muted-foreground text-xs">
                      {t(destinationKindLabelKey[kind])}
                    </span>
                  </span>
                  {item.adCustomers30d > 0 ? (
                    <Badge variant="secondary">
                      {t("conversions.overview.worth.adCustomers", {
                        count: item.adCustomers30d,
                      })}
                    </Badge>
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
        {list.hasNextPage ? (
          <Button
            disabled={list.isFetchingNextPage}
            onClick={() => list.fetchNextPage()}
            variant="outline"
          >
            {t("actions.loadMore")}
          </Button>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
