"use client"

import type { ConversionEventItem } from "@chatbotx.io/business"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useFormatter, useTranslations } from "next-intl"
import {
  useCustomerLabels,
  useDestinationLabel,
  useSourceLabels,
} from "../hooks/use-event-labels"
import { eventTitle } from "../lib/event-display"
import { EventStatus } from "./event-status"

type EventsListProps = {
  items: ConversionEventItem[]
  onOpen: (eventId: string) => void
}

function EventTitle({
  item,
  onOpen,
}: {
  item: ConversionEventItem
  onOpen: (eventId: string) => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  return (
    <button
      className="flex min-w-0 flex-wrap items-center gap-2 text-start font-medium underline-offset-2 hover:underline"
      onClick={() => onOpen(item.id)}
      type="button"
    >
      <span className="truncate">{eventTitle(t, format, item)}</span>
      {item.isTest ? (
        <Badge variant="outline">{t("conversions.events.test")}</Badge>
      ) : null}
    </button>
  )
}

function EventTime({ item }: { item: ConversionEventItem }) {
  const format = useFormatter()
  return (
    <time dateTime={item.occurredAt.toISOString()}>
      {format.dateTime(item.occurredAt, {
        dateStyle: "medium",
        timeStyle: "short",
      })}
    </time>
  )
}

function EventRow({
  item,
  onOpen,
}: {
  item: ConversionEventItem
  onOpen: (eventId: string) => void
}) {
  const customer = useCustomerLabels(item)
  const destination = useDestinationLabel(item)
  const source = useSourceLabels(item)
  return (
    <TableRow>
      <TableCell className="max-w-56">
        <EventTitle item={item} onOpen={onOpen} />
      </TableCell>
      <TableCell className="max-w-48">
        <div className="flex flex-col">
          <span className="truncate">{customer.name}</span>
          {customer.matched ? (
            <span className="truncate text-muted-foreground text-xs">
              {customer.matched}
            </span>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="hidden max-w-48 truncate lg:table-cell">
        {destination}
      </TableCell>
      <TableCell className="hidden max-w-56 lg:table-cell">
        <div className="flex flex-col">
          <span>{source.kind}</span>
          {source.detail ? (
            <span className="truncate text-muted-foreground text-xs">
              {source.detail}
            </span>
          ) : null}
        </div>
      </TableCell>
      <TableCell>
        <EventStatus event={item} />
      </TableCell>
      <TableCell className="text-end text-muted-foreground text-sm">
        <EventTime item={item} />
      </TableCell>
    </TableRow>
  )
}

function EventCard({
  item,
  onOpen,
}: {
  item: ConversionEventItem
  onOpen: (eventId: string) => void
}) {
  const customer = useCustomerLabels(item)
  const destination = useDestinationLabel(item)
  const source = useSourceLabels(item)
  return (
    <li className="flex flex-col gap-2 rounded-xl border bg-card p-3">
      <div className="flex items-start justify-between gap-2">
        <EventTitle item={item} onOpen={onOpen} />
        <span className="shrink-0 text-muted-foreground text-xs">
          <EventTime item={item} />
        </span>
      </div>
      <EventStatus event={item} />
      <div className="grid gap-0.5 text-sm">
        <span>{customer.name}</span>
        <span className="text-muted-foreground text-xs">{destination}</span>
        <span className="text-muted-foreground text-xs">
          {[source.kind, source.detail].filter(Boolean).join(" · ")}
        </span>
      </div>
    </li>
  )
}

/** The events as a table from `sm` up and as cards on a phone: the same fields either way. */
export function EventsList({ items, onOpen }: EventsListProps) {
  const t = useTranslations()
  return (
    <>
      <div className="rounded-xl border bg-card max-sm:hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("conversions.events.columns.event")}</TableHead>
              <TableHead>{t("conversions.events.columns.customer")}</TableHead>
              <TableHead className="hidden lg:table-cell">
                {t("conversions.events.columns.destination")}
              </TableHead>
              <TableHead className="hidden lg:table-cell">
                {t("conversions.events.columns.source")}
              </TableHead>
              <TableHead>{t("conversions.events.columns.status")}</TableHead>
              <TableHead className="text-end">
                {t("conversions.events.columns.time")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <EventRow item={item} key={item.id} onOpen={onOpen} />
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-2 sm:hidden">
        {items.map((item) => (
          <EventCard item={item} key={item.id} onOpen={onOpen} />
        ))}
      </ul>
    </>
  )
}
