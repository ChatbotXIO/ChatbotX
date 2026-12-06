"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import type { ConversionSetupStepKey } from "@chatbotx.io/business/conversions/setup-vocabulary"
import {
  classifyingReason,
  hasConnection,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { SearchIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { parseAsString, parseAsStringEnum, useQueryState } from "nuqs"
import { useState } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { useCapiConnectResult } from "@/hooks/use-capi-connect-result"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import {
  type BulkConnectSelectionState,
  useBulkConnectSelection,
} from "../hooks/use-bulk-connect-selection"
import {
  useConversionDestinations,
  useDestinationCounts,
  useInvalidateConversions,
} from "../hooks/use-conversions"
import { disabledReasonFor, disabledReasonKey } from "../lib/access"
import { parseDestinationDeepLink } from "../lib/destination-path"
import {
  CLASSIFICATION_ORDER,
  classificationDotClass,
  classificationLabelKey,
  destinationKindOf,
  fixStepOf,
  reasonHelpKey,
  statusLabelKey,
} from "../lib/destination-status"
import { destinationKindLabelKey } from "../lib/event-display"
import { AddDestinationDialog } from "./add-destination-dialog"
import { BulkConnectBar, BulkSelectCheckbox } from "./bulk-connect-bar"
import { BulkConnectResult } from "./bulk-connect-result"
import { ChoiceChips } from "./choice-chips"
import { useConversionsAccess } from "./conversions-access-provider"
import type { WhatsappConnectData } from "./destination-connect-button"
import { DestinationDrawer } from "./destination-drawer"
import { DestinationRowActions } from "./destination-row-actions"
import { EditDestinationDialog } from "./edit-destination-dialog"
import { SectionError } from "./section-error"
import { SendEventDialog } from "./send-event-dialog"
import { SetupWizard } from "./setup-wizard"

const SEARCH_DEBOUNCE_MS = 300
const PAGE_SIZE = 30
const GOOGLE_CHIP = "google"
const ALL_CHIP = "all"
const CHIPS = [ALL_CHIP, ...CLASSIFICATION_ORDER, GOOGLE_CHIP] as const
type Chip = (typeof CHIPS)[number]

const chipLabelKey = {
  all: "conversions.destinations.chips.all",
  ready: "conversions.status.ready",
  needsAttention: classificationLabelKey.needsAttention,
  setupNotFinished: classificationLabelKey.setupNotFinished,
  waiting: classificationLabelKey.waiting,
  notConnected: classificationLabelKey.notConnected,
  unavailable: classificationLabelKey.unavailable,
  google: "conversions.kind.google",
} as const satisfies Record<Chip, string>

type StatusCounts = Partial<
  Record<(typeof CLASSIFICATION_ORDER)[number], number>
>

function chipCount(chip: Chip, counts: StatusCounts | null): number | null {
  if (!counts || chip === GOOGLE_CHIP) {
    return null
  }
  if (chip === ALL_CHIP) {
    return CLASSIFICATION_ORDER.reduce(
      (sum, key) => sum + (counts[key] ?? 0),
      0,
    )
  }
  return counts[chip] ?? 0
}

type DestinationRowProps = {
  item: ConversionDestinationItem
  bulk: BulkConnectSelectionState
  onOpen: (key: string) => void
  onOpenWizard: (key: string, step: ConversionSetupStepKey | null) => void
  onEdit: (key: string) => void
  onSendEvent: (key: string) => void
  onChanged: () => void
}

function StatusCell({
  item,
  onOpenWizard,
}: Pick<DestinationRowProps, "item" | "onOpenWizard">) {
  const t = useTranslations()
  const fixStep = fixStepOf(item.setup)
  const dot = (
    <span
      aria-hidden="true"
      className={cn(
        "size-2 shrink-0 rounded-full",
        classificationDotClass[item.setup.classification],
      )}
    />
  )
  const label = t(statusLabelKey(item.setup))
  return (
    <div className="flex flex-col items-start gap-1">
      {fixStep && item.platform !== "google" ? (
        <button
          className="flex items-center gap-2 text-start text-sm underline-offset-2 hover:underline"
          onClick={() => onOpenWizard(item.destinationKey, fixStep)}
          type="button"
        >
          {dot}
          {label}
        </button>
      ) : (
        <span className="flex items-center gap-2 text-sm">
          {dot}
          {label}
        </span>
      )}
      {classifyingReason(item.setup) === "connectFailed" ? (
        <span className="text-muted-foreground text-xs">
          {t(reasonHelpKey.connectFailed)}
        </span>
      ) : null}
    </div>
  )
}

/** "N of M on", or "No rules" with an Add rule shortcut where a connected destination has none. */
function AutoSendCell({
  item,
  onOpenWizard,
}: Pick<DestinationRowProps, "item" | "onOpenWizard">) {
  const t = useTranslations()
  const access = useConversionsAccess()
  const writeReason = disabledReasonFor(access, "write")
  if (item.platform === "google") {
    return "—"
  }
  const { enabled, total } = item.autoSendRules
  if (total > 0) {
    return t("conversions.destinations.autoSendValue", { enabled, total })
  }
  return (
    <span className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
      {t("conversions.destinations.noRules")}
      {hasConnection(item.setup) ? (
        <Button
          className="h-auto p-0"
          disabled={writeReason !== null}
          onClick={() => onOpenWizard(item.destinationKey, "whenToSend")}
          size="sm"
          title={writeReason ? t(disabledReasonKey[writeReason]) : undefined}
          type="button"
          variant="link"
        >
          {t("conversions.destinations.addRule")}
        </Button>
      ) : null}
    </span>
  )
}

function DestinationRow({
  item,
  bulk,
  onOpen,
  onOpenWizard,
  onEdit,
  onSendEvent,
  onChanged,
}: DestinationRowProps) {
  const t = useTranslations()
  const format = useFormatter()
  const kind = destinationKindOf(item)
  // A bulk connect that did not work for this one: read from the persisted setup state.
  const isConnectFailed = classifyingReason(item.setup) === "connectFailed"

  return (
    <TableRow
      className={isConnectFailed ? "bg-destructive/5" : undefined}
      data-connect-failed={isConnectFailed || undefined}
    >
      <TableCell className="w-8">
        <BulkSelectCheckbox item={item} state={bulk} />
      </TableCell>
      <TableCell className="max-w-36 sm:max-w-64">
        <button
          className="flex min-w-0 flex-col text-start"
          onClick={() => onOpen(item.destinationKey)}
          type="button"
        >
          <span className="truncate font-medium">{item.name}</span>
          <span className="truncate text-muted-foreground text-xs">
            {t(destinationKindLabelKey[kind])}
            {item.subtitle ? ` · ${item.subtitle}` : ""}
          </span>
        </button>
      </TableCell>
      <TableCell>
        <StatusCell item={item} onOpenWizard={onOpenWizard} />
      </TableCell>
      <TableCell className="hidden text-end tabular-nums md:table-cell">
        {format.number(item.adCustomers30d)}
      </TableCell>
      <TableCell className="hidden text-end tabular-nums md:table-cell">
        {item.lifetime ? format.number(item.lifetime.sent) : "—"}
      </TableCell>
      <TableCell className="hidden text-end tabular-nums md:table-cell">
        {item.lifetime ? format.number(item.lifetime.failed) : "—"}
      </TableCell>
      <TableCell className="hidden text-end tabular-nums lg:table-cell">
        <AutoSendCell item={item} onOpenWizard={onOpenWizard} />
      </TableCell>
      <TableCell className="hidden text-end text-muted-foreground text-sm lg:table-cell">
        {item.lastSentAt
          ? format.dateTime(item.lastSentAt, { dateStyle: "medium" })
          : "—"}
      </TableCell>
      <TableCell className="w-px">
        <DestinationRowActions
          item={item}
          onChanged={onChanged}
          onEdit={onEdit}
          onOpenWizard={onOpenWizard}
          onSendEvent={onSendEvent}
        />
      </TableCell>
    </TableRow>
  )
}

function TableSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      {["a", "b", "c", "d", "e"].map((key) => (
        <Skeleton className="h-14 w-full" key={key} />
      ))}
    </div>
  )
}

export function DestinationsView({
  whatsapp,
}: {
  whatsapp: WhatsappConnectData
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const invalidate = useInvalidateConversions()
  const bulk = useBulkConnectSelection()
  const [chip, setChip] = useQueryState(
    "classification",
    parseAsStringEnum([...CHIPS]).withDefault(ALL_CHIP),
  )
  const [search, setSearch] = useQueryState("q", parseAsString.withDefault(""))
  const [destinationParam, setDestinationParam] = useQueryState("destination")
  const [stepParam, setStepParam] = useQueryState("step")
  const link = parseDestinationDeepLink({
    destination: destinationParam,
    step: stepParam,
  })
  // The wizard is open when the link names a step; a row's status or a drawer's fix opens it too.
  const [wizard, setWizard] = useState<{
    step: ConversionSetupStepKey | null
  } | null>(() =>
    link.destinationKey && link.step ? { step: link.step } : null,
  )

  // After the Facebook OAuth round trip the wizard reloads the state and lands on
  // the first unfinished step (it never guesses the next one from the result).
  useCapiConnectResult(() => {
    invalidate()
    setWizard((current) => (current ? { step: null } : current))
  })

  const [adding, setAdding] = useState(false)
  // The Edit dialog of a connected destination opens over the table or its drawer.
  const [editing, setEditing] = useState<string | null>(null)
  // The Send event dialog opened from one destination: the event goes there.
  const [sendingTo, setSendingTo] = useState<string | null>(null)
  const debouncedSearch = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS)
  const counts = useDestinationCounts().data ?? null
  const destinations = useConversionDestinations({
    classification:
      chip === ALL_CHIP || chip === GOOGLE_CHIP ? undefined : chip,
    platform: chip === GOOGLE_CHIP ? "google" : undefined,
    search: debouncedSearch || undefined,
    sort: "operational",
    limit: PAGE_SIZE,
  })
  const items = destinations.data?.pages.flatMap((page) => page.data) ?? []
  const hasFilters = chip !== ALL_CHIP || debouncedSearch !== ""

  const openDrawer = (key: string) => {
    setWizard(null)
    setStepParam(null)
    setDestinationParam(key)
  }
  const openWizard = (key: string, step: ConversionSetupStepKey | null) => {
    setDestinationParam(key)
    setWizard({ step })
  }
  const closeAll = () => {
    setWizard(null)
    setDestinationParam(null)
    setStepParam(null)
  }
  const clearFilters = () => {
    setChip(null)
    setSearch(null)
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-bold text-xl">
          {t("conversions.tabs.destinations")}
        </h1>
        <Button onClick={() => setAdding(true)} type="button" variant="outline">
          {t("conversions.destinations.add")}
        </Button>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <ChoiceChips
          label={t("conversions.destinations.filterLabel")}
          onChange={(value) => setChip(value === ALL_CHIP ? null : value)}
          options={CHIPS.filter(
            // Quiet states appear as chips only when something is in them.
            (value) =>
              !(
                (value === "waiting" || value === "unavailable") &&
                chipCount(value, counts) === 0
              ),
          ).map((value) => ({
            value,
            label: t(chipLabelKey[value]),
            count: chipCount(value, counts),
          }))}
          value={chip}
        />
        <div className="relative ms-auto w-full sm:w-64">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground"
          />
          <Input
            aria-label={t("conversions.destinations.search")}
            className="ps-8"
            onChange={(event) => setSearch(event.target.value || null)}
            placeholder={t("conversions.destinations.search")}
            value={search}
          />
        </div>
      </div>
      <BulkConnectResult onShowFailed={() => setChip("needsAttention")} />
      {chip === "ready" ? (
        <p className="text-muted-foreground text-xs">
          {t("conversions.destinations.readyHelp")}
        </p>
      ) : null}

      {destinations.isPending ? <TableSkeleton /> : null}
      {destinations.isError ? (
        <SectionError
          onRetry={() => destinations.refetch()}
          title={t("conversions.tabs.destinations")}
        />
      ) : null}
      {!(destinations.isPending || destinations.isError) &&
      items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <p className="font-medium">
            {t(
              hasFilters
                ? "conversions.destinations.filteredEmpty"
                : "conversions.destinations.empty.title",
            )}
          </p>
          {hasFilters ? (
            <Button onClick={clearFilters} type="button" variant="outline">
              {t("conversions.destinations.clearFilters")}
            </Button>
          ) : (
            <>
              <p className="max-w-prose text-muted-foreground text-sm">
                {t("conversions.destinations.empty.description")}
              </p>
              <Button
                nativeButton={false}
                render={
                  <Link href={`/channels/create?workspaceId=${workspaceId}`} />
                }
              >
                {t("conversions.destinations.empty.cta")}
              </Button>
            </>
          )}
        </div>
      ) : null}
      {items.length > 0 ? (
        <div className="rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  <span className="sr-only">
                    {t("conversions.bulk.columnLabel")}
                  </span>
                </TableHead>
                <TableHead>
                  {t("conversions.destinations.columns.destination")}
                </TableHead>
                <TableHead>{t("conversions.events.columns.status")}</TableHead>
                <TableHead className="hidden text-end md:table-cell">
                  {t("conversions.destinations.columns.adCustomers")}
                </TableHead>
                <TableHead className="hidden text-end md:table-cell">
                  {t("conversions.destinations.columns.sent")}
                </TableHead>
                <TableHead className="hidden text-end md:table-cell">
                  {t("conversions.destinations.columns.failed")}
                </TableHead>
                <TableHead className="hidden text-end lg:table-cell">
                  {t("conversions.autoSend.title")}
                </TableHead>
                <TableHead className="hidden text-end lg:table-cell">
                  {t("conversions.destinations.columns.lastSent")}
                </TableHead>
                <TableHead className="w-px whitespace-nowrap text-end">
                  {t("actions.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <DestinationRow
                  bulk={bulk}
                  item={item}
                  key={item.destinationKey}
                  onChanged={invalidate}
                  onEdit={setEditing}
                  onOpen={openDrawer}
                  onOpenWizard={openWizard}
                  onSendEvent={setSendingTo}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      <BulkConnectBar state={bulk} />
      {destinations.hasNextPage ? (
        <Button
          className="self-center"
          disabled={destinations.isFetchingNextPage}
          onClick={() => destinations.fetchNextPage()}
          type="button"
          variant="outline"
        >
          {t("actions.loadMore")}
        </Button>
      ) : null}

      {adding ? (
        <AddDestinationDialog
          onClose={() => setAdding(false)}
          onPick={(key) => {
            setAdding(false)
            openWizard(key, "connect")
          }}
        />
      ) : null}
      {link.destinationKey && wizard ? (
        <SetupWizard
          destinationKey={link.destinationKey}
          onClose={closeAll}
          onStepChange={(step) => setWizard({ step })}
          step={wizard.step}
          whatsapp={whatsapp}
        />
      ) : null}
      {editing ? (
        <EditDestinationDialog
          destinationKey={editing}
          onClose={() => setEditing(null)}
          whatsapp={whatsapp}
        />
      ) : null}
      {link.destinationKey && !wizard ? (
        <DestinationDrawer
          destinationKey={link.destinationKey}
          onClose={closeAll}
          onEdit={setEditing}
          onOpenWizard={(step) => openWizard(link.destinationKey ?? "", step)}
          onSendEvent={setSendingTo}
        />
      ) : null}
      {sendingTo ? (
        <SendEventDialog
          destinationKey={sendingTo}
          onClose={() => setSendingTo(null)}
        />
      ) : null}
    </div>
  )
}
