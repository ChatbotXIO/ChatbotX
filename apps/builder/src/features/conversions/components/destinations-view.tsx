"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import type { ConversionSetupStepKey } from "@chatbotx.io/business/conversions/setup-vocabulary"
import {
  classifyingReason,
  hasConnection,
  isConnected,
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
import { SiGoogleads, SiGoogleadsHex } from "@icons-pack/react-simple-icons"
import { SearchIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { parseAsString, parseAsStringEnum, useQueryState } from "nuqs"
import { type ReactNode, useId, useState } from "react"
import type { z } from "zod"
import { InboxPageAvatar } from "@/features/inboxes/components/inbox-page-avatar"
import { useInboxAvatars } from "@/features/inboxes/hooks/use-inbox-avatars"
import { useWhatsappSessionToast } from "@/features/integration-whatsapp/hooks/use-whatsapp-session-toast"
import type { WhatsappSessionResult } from "@/features/integration-whatsapp/libs/session-result"
import type { whatsappCapiResultSchema } from "@/features/integration-whatsapp/schema"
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

type WhatsappCapiSessionResult = WhatsappSessionResult<
  z.infer<typeof whatsappCapiResultSchema>
>

/** A WhatsApp return reopens its wizard or Edit dialog once, from these: a reload must not reopen them. */
const WHATSAPP_RETURN_SURFACE_PARAMS = ["edit", "step"] as const

import {
  CLASSIFICATION_ORDER,
  classificationDotClass,
  classificationLabelKey,
  destinationKindOf,
  fixActionLabelKey,
  fixActionNeed,
  fixActionOf,
  fixStepOf,
  reasonHelpKey,
  statusLabelKey,
} from "../lib/destination-status"
import { destinationKindLabelKey } from "../lib/event-display"
import { conversionsEventsPath } from "../lib/event-filters"
import { AddDestinationDialog } from "./add-destination-dialog"
import { BulkConnectBar, BulkSelectCheckbox } from "./bulk-connect-bar"
import { BulkConnectResult } from "./bulk-connect-result"
import { ChoiceChips } from "./choice-chips"
import { useConversionsAccess } from "./conversions-access-provider"
import type { WhatsappConnectData } from "./destination-connect-button"
import { DestinationDrawer } from "./destination-drawer"
import { DestinationRowActions } from "./destination-row-actions"
import { EditDestinationDialog } from "./edit-destination-dialog"
import { LeadStatusSection } from "./lead-status-section"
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
  /** The Page picture; null shows the channel's brand mark. */
  avatar: string | null
  bulk: BulkConnectSelectionState
  onOpen: (key: string) => void
  onOpenWizard: (key: string, step: ConversionSetupStepKey | null) => void
  onEdit: (key: string) => void
  onSendEvent: (key: string) => void
  onChanged: () => void
}

/** A small text button under the status: always visible, so the next step never hides behind a hover. */
const FIX_LINK_CLASS = "h-auto p-0 font-medium text-xs"

/**
 * Connected or not and, under it, the one thing to do next. A working connection
 * always reads "Connected" in green, with what is left as a suggestion; any other
 * row keeps its own state (not connected, reconnect needed, Google Ads).
 */
function StatusCell({
  item,
  onOpenWizard,
}: Pick<DestinationRowProps, "item" | "onOpenWizard">) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const reasonId = useId()
  const fix = fixActionOf(item.setup)
  const fixStep = fixStepOf(item.setup)
  const connected = isConnected(item.setup)
  let fixControl: ReactNode = null
  if (fix === "viewEvents") {
    // Failing events are read in Events, not fixed in a setup step.
    fixControl = (
      <Button
        className={FIX_LINK_CLASS}
        nativeButton={false}
        render={
          <Link
            href={conversionsEventsPath(workspaceId, {
              destinations: [item.destinationKey],
              status: "failed",
            })}
          />
        }
        variant="link"
      >
        {t(fixActionLabelKey.viewEvents)}
      </Button>
    )
  } else if (fix) {
    const need = fixActionNeed[fix]
    const reason = need ? disabledReasonFor(access, need) : null
    // The wrapper carries the tooltip (a disabled button swallows hover); the
    // reason is also read to assistive technology.
    fixControl = (
      <span title={reason ? t(disabledReasonKey[reason]) : undefined}>
        <Button
          aria-describedby={reason ? reasonId : undefined}
          className={FIX_LINK_CLASS}
          disabled={reason !== null}
          onClick={() => onOpenWizard(item.destinationKey, fixStep)}
          type="button"
          variant="link"
        >
          {t(fixActionLabelKey[fix])}
        </Button>
        {reason ? (
          <span className="sr-only" id={reasonId}>
            {t(disabledReasonKey[reason])}
          </span>
        ) : null}
      </span>
    )
  }
  return (
    <div className="flex flex-col items-start gap-0.5">
      <span className="flex items-center gap-2 text-sm">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full",
            classificationDotClass[
              connected ? "ready" : item.setup.classification
            ],
          )}
        />
        {t(
          connected ? "metaConversions.connected" : statusLabelKey(item.setup),
        )}
      </span>
      {classifyingReason(item.setup) === "connectFailed" ? (
        <span className="text-muted-foreground text-xs">
          {t(reasonHelpKey.connectFailed)}
        </span>
      ) : null}
      {fixControl ? (
        <span className="flex items-center gap-1 ps-4 text-xs">
          {connected ? (
            <span className="text-muted-foreground">
              {t("conversions.destinations.suggestion")}
            </span>
          ) : null}
          {fixControl}
        </span>
      ) : null}
    </div>
  )
}

/**
 * A Meta destination that has never sent and is not connected: its zero counts
 * would read as "connected, nothing yet", so they show "—" (a disconnected one
 * keeps the history it has).
 */
const hasNoActivity = (item: ConversionDestinationItem): boolean =>
  item.platform === "meta" &&
  !hasConnection(item.setup) &&
  (item.lifetime?.sent ?? 0) === 0 &&
  (item.lifetime?.failed ?? 0) === 0 &&
  item.autoSendRules.total === 0

/** "N of M on"; "—" without rules. A rule is added from the status or the Actions menu. */
function AutoSendCell({ item }: Pick<DestinationRowProps, "item">) {
  const t = useTranslations()
  const { enabled, total } = item.autoSendRules
  return total > 0
    ? t("conversions.destinations.autoSendValue", { enabled, total })
    : "—"
}

/** The Page picture with its channel mark, or the Google Ads mark; hidden from screen readers (the name is next to it). */
function DestinationAvatar({
  item,
  avatar,
}: Pick<DestinationRowProps, "item" | "avatar">) {
  if (item.channel) {
    return <InboxPageAvatar avatar={avatar} channel={item.channel} />
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted"
    >
      <SiGoogleads className="size-3.5" color={SiGoogleadsHex} />
    </span>
  )
}

function DestinationRow({
  item,
  avatar,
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
  const count = (value: number | undefined) =>
    value === undefined || hasNoActivity(item) ? "—" : format.number(value)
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
          className="flex min-w-0 items-center gap-3 text-start"
          onClick={() => onOpen(item.destinationKey)}
          type="button"
        >
          <DestinationAvatar avatar={avatar} item={item} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{item.name}</span>
            <span className="truncate text-muted-foreground text-xs">
              {t(destinationKindLabelKey[kind])}
              {item.subtitle ? ` · ${item.subtitle}` : ""}
            </span>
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
        {count(item.lifetime?.sent)}
      </TableCell>
      <TableCell className="hidden text-end tabular-nums md:table-cell">
        {count(item.lifetime?.failed)}
      </TableCell>
      <TableCell className="hidden text-end tabular-nums lg:table-cell">
        <AutoSendCell item={item} />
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
  whatsappCapiResult,
}: {
  whatsapp: WhatsappConnectData
  /** A WhatsApp CAPI connect's result, when its callback returned here. */
  whatsappCapiResult?: WhatsappCapiSessionResult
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
  const [editParam] = useQueryState("edit")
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
  // WhatsApp's same-tab connect returns to the wizard or Edit dialog it left and,
  // as its old in-page connect did, only reloads the data: the wizard keeps its step.
  useWhatsappSessionToast(whatsappCapiResult, {
    successMessage: t("metaConversions.connect.success"),
    onChanged: invalidate,
    clearParams: WHATSAPP_RETURN_SURFACE_PARAMS,
  })

  const [adding, setAdding] = useState(false)
  // The Edit dialog of a connected destination opens over the table or its drawer.
  // A WhatsApp connect started in the Edit dialog reopens it on return (`edit`).
  const [editing, setEditing] = useState<string | null>(() =>
    whatsappCapiResult
      ? parseDestinationDeepLink({ destination: editParam }).destinationKey
      : null,
  )
  // The Edit dialog over whatever it was opened from: the wizard, the drawer or the table.
  const editReturnParams = (key: string): Record<string, string> => {
    if (!link.destinationKey) {
      return { edit: key }
    }
    if (!wizard) {
      return { edit: key, destination: link.destinationKey }
    }
    return {
      edit: key,
      destination: link.destinationKey,
      step: wizard.step ?? "connect",
    }
  }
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
  const avatarByInbox = useInboxAvatars(
    workspaceId,
    items.flatMap((item) => (item.inboxId ? [item.inboxId] : [])),
  )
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
                  avatar={
                    item.inboxId
                      ? (avatarByInbox.get(item.inboxId)?.avatar ?? null)
                      : null
                  }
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

      <LeadStatusSection />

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
          onEditConnection={setEditing}
          onStepChange={(step) => setWizard({ step })}
          step={wizard.step}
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
      {/* After the drawer: Edit opens over it, also when both reopen at once after a WhatsApp connect. */}
      {editing ? (
        <EditDestinationDialog
          destinationKey={editing}
          onClose={() => setEditing(null)}
          whatsapp={whatsapp}
          whatsappReturnParams={editReturnParams(editing)}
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
