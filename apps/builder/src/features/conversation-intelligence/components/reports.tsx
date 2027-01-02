"use client"
import {
  DateRangePresetFilter,
  resolvePresetOption,
} from "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter"
import { formatDuration } from "@chatbotx.io/analytics-nextjs/utils/format-duration"
import {
  defaultHiddenReports,
  emptyReportLayoutColors,
  type IntelligenceReportId,
  intelligenceReportCatalog,
  intelligenceReportIds,
  type ReportLayoutColors,
  reportLayoutHex,
} from "@chatbotx.io/database/partials"
import BarChart from "@chatbotx.io/ui/components/charts/bar-chart"
import { ChartCardProvider } from "@chatbotx.io/ui/components/charts/chart-card-context"
import { DonutChart } from "@chatbotx.io/ui/components/charts/donut-chart"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card as CardContainer } from "@chatbotx.io/ui/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@chatbotx.io/ui/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { eachDayOfInterval } from "date-fns"
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Download,
  Ellipsis,
  EyeOff,
  Info,
  Maximize,
  Move,
  Palette,
  Plus,
  X,
} from "lucide-react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { createLoader, useQueryStates } from "nuqs"
import { useState } from "react"
import { downloadTextFile } from "@/features/conversions/lib/download-file"
import { formatChangePercent } from "@/features/post-analytics/lib/analytics-format"
import { toDayKey } from "@/features/post-analytics/lib/day-range"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { intelligenceErrorKey } from "../lib/error-key"
import { findingCodes, outcomes, sentiment } from "../lib/labels"
import {
  reportParsers,
  reportTabs,
  reportWindow,
} from "../lib/report-search-params"
import {
  outcomeColors,
  RankedIssues,
  ReportTrend,
  sentimentColors,
} from "./report-charts"
import {
  metricValue,
  reportHints,
  reportLabel,
  reportLabels,
} from "./report-labels"

type Card = Awaited<
  ReturnType<typeof client.conversationIntelligenceAPI.getReports>
>["cards"][number]
type Layout = {
  /** The saved version a draft started from: a refetch must not replace it. */
  version: number
  order: string[]
  hidden: string[]
  colors: ReportLayoutColors
}
const loadReportFilters = createLoader(reportParsers)
const cardTabs = new Map<string, string>(
  intelligenceReportCatalog.map(([id, tab]) => [id, tab]),
)

const isReportId = (id: string): id is IntelligenceReportId =>
  intelligenceReportIds.some((item) => item === id)

/** Built-in chart colours with the workspace's saved overrides applied. */
function withOverrides(
  defaults: Map<string, string>,
  overrides: Partial<Record<string, string>>,
) {
  return new Map(
    [...defaults].map(([key, color]) => [key, overrides[key] ?? color]),
  )
}

export function IntelligenceReports({
  workspaceId,
  timezone,
}: {
  workspaceId: string
  timezone: string
}) {
  const t = useTranslations("conversationIntelligence")
  const actions = useTranslations("actions")
  const format = useFormatter()
  const cache = useQueryClient()
  const [, setFilters] = useQueryStates(reportParsers, {
    history: "push",
    shallow: true,
    scroll: false,
  })
  // Back can restore the previous URL before Next observes an optimistic update.
  // Read the selected tab and the report input from the same committed URL.
  const { from, to, tab, channels, inboxIds } = loadReportFilters(
    useSearchParams(),
  )
  const period = reportWindow(from, to, timezone)
  const { today, range, valid } = period
  const days = valid
    ? eachDayOfInterval({ start: range.from, end: range.to }).map(toDayKey)
    : []
  const capabilities = useQuery(
    orpc.conversationIntelligenceAPI.getCapabilities.queryOptions({
      input: { workspaceId },
    }),
  )
  const canCustomize = capabilities.data?.canCustomizeReports === true
  const canExport = capabilities.data?.canExportReports === true
  const layoutOptions =
    orpc.conversationIntelligenceAPI.getReportLayout.queryOptions({
      input: { workspaceId },
    })
  const layoutQuery = useQuery(layoutOptions)
  const saved: Layout = layoutQuery.data ?? {
    version: 0,
    order: [],
    hidden: [...defaultHiddenReports],
    colors: emptyReportLayoutColors,
  }
  // A draft exists only while Customize is open; saving applies it to everyone.
  const [draft, setDraft] = useState<Layout | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [colorsOpen, setColorsOpen] = useState(false)
  const [layoutError, setLayoutError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const layout = draft ?? saved
  const [expandedId, setExpanded] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const input = {
    workspaceId,
    from: period.from,
    to: period.to,
    channels,
    inboxIds,
  }
  const query = useQuery(
    orpc.conversationIntelligenceAPI.getReports.queryOptions({
      input: { ...input, summaryOnly: true },
      enabled: valid,
      retry: false,
    }),
  )
  const data = valid && !query.isError ? query.data : undefined
  const labels = reportLabels(t)
  const hints = reportHints(t)
  const tabs = {
    outcomes: t("outcomesTab"),
    issues: t("issuesTab"),
    commitments: t("commitments"),
    business: t("businessInsights"),
  }
  const byId = new Map((data?.cards ?? []).map((card) => [card.id, card]))
  const ordered = [...new Set([...layout.order, ...intelligenceReportIds])]
  const tabIds = ordered.filter((id) => cardTabs.get(id) === tab)
  const visibleIds = tabIds.filter((id) => !layout.hidden.includes(id))
  const hiddenIds = tabIds.filter((id) => layout.hidden.includes(id))
  const cards = visibleIds.flatMap((id) => {
    const card = byId.get(id)
    return card ? [card] : []
  })
  const expanded = cards.find((card) => card.id === expandedId)
  const colors = {
    outcomes: withOverrides(outcomeColors, layout.colors.outcomes),
    sentiments: withOverrides(sentimentColors, layout.colors.sentiments),
  }
  const customize = (change: (current: Layout) => Layout, id?: string) => {
    setLayoutError(null)
    setDraft(change(draft ?? saved))
    setFocused(id ?? null)
  }
  const move = (id: string, direction: number) => {
    const index = visibleIds.indexOf(id)
    const target = visibleIds[index + direction]
    if (!target) {
      return
    }
    customize((current) => {
      const order = [...ordered]
      order[ordered.indexOf(target)] = id
      order[ordered.indexOf(id)] = target
      return { ...current, order }
    }, id)
  }
  const cancel = () => {
    setDraft(null)
    setFocused(null)
    setLayoutError(null)
  }
  const save = async () => {
    if (!draft) {
      return
    }
    setSaving(true)
    setLayoutError(null)
    try {
      const next = await client.conversationIntelligenceAPI.updateReportLayout({
        workspaceId,
        expectedVersion: draft.version,
        order: ordered.filter(isReportId),
        hidden: draft.hidden.filter(isReportId),
        colors: draft.colors,
      })
      cache.setQueryData(layoutOptions.queryKey, next)
      cancel()
    } catch (error) {
      const key = intelligenceErrorKey(error)
      if (key === "conflict") {
        // Someone else saved first: show their layout, to customize it again.
        await cache.invalidateQueries({ queryKey: layoutOptions.queryKey })
        cancel()
      }
      setLayoutError(t(key))
    } finally {
      setSaving(false)
    }
  }
  const exportCsv = async (cardIds?: IntelligenceReportId[]) => {
    setExporting(true)
    setExportError(null)
    try {
      const file = await client.conversationIntelligenceAPI.exportReports({
        ...input,
        cardIds,
      })
      downloadTextFile({
        fileName: file.filename,
        mimeType: file.contentType,
        content: `\uFEFF${file.content}`,
      })
    } catch (error) {
      const key = intelligenceErrorKey(error)
      setExportError(t(key === "error" ? "exportFailed" : key))
    } finally {
      setExporting(false)
    }
  }
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-semibold text-base">{t("title")}</h1>
          <p className="text-muted-foreground text-xs">
            {timezone}
            {data &&
              ` · ${format.dateTime(data.updatedAt, { dateStyle: "short", timeStyle: "short", timeZone: timezone })}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangePresetFilter
            defaultPreset={resolvePresetOption(range, undefined, today)}
            initialFrom={range.from.getTime()}
            initialTo={range.to.getTime()}
            key={`${from}-${to}`}
            onChange={(next) =>
              setFilters({ from: toDayKey(next.from), to: toDayKey(next.to) })
            }
            onRefresh={() => {
              if (valid) {
                query.refetch()
                cache.invalidateQueries({
                  queryKey: orpc.conversationIntelligenceAPI.listFindings.key({
                    input: { workspaceId },
                  }),
                })
              }
            }}
            today={today}
          />
          {canExport && (
            <Button
              aria-label={t("exportCsv")}
              disabled={!data || exporting}
              onClick={() => exportCsv()}
              size="sm"
              title={t("allCards")}
              variant="outline"
            >
              <Download />
              {t("exportCsv")}
              <span className="hidden sm:inline"> · {t("allCards")}</span>
            </Button>
          )}
          {canCustomize && !draft && (
            <Button
              disabled={layoutQuery.isPending}
              onClick={() => customize((current) => current)}
              size="sm"
              variant="outline"
            >
              {t("customize")}
            </Button>
          )}
        </div>
      </div>
      {draft && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2"
          role="toolbar"
        >
          <p className="me-auto text-muted-foreground text-xs">
            {t("customizeHint")}
          </p>
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={!hiddenIds.length}
              render={<Button size="sm" variant="outline" />}
            >
              <Plus />
              {t("addReport")}
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {hiddenIds.map((id) => (
                <DropdownMenuItem
                  key={id}
                  onClick={() =>
                    customize(
                      (current) => ({
                        ...current,
                        hidden: current.hidden.filter((item) => item !== id),
                      }),
                      id,
                    )
                  }
                >
                  {labels[id]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            onClick={() => setColorsOpen(true)}
            size="sm"
            variant="outline"
          >
            <Palette />
            {t("chartColors")}
          </Button>
          <Button
            onClick={() =>
              customize((current) => ({
                ...current,
                order: [],
                hidden: [...defaultHiddenReports],
              }))
            }
            size="sm"
            variant="ghost"
          >
            {t("restoreLayout")}
          </Button>
          <Button
            onClick={() =>
              customize((current) => ({
                ...current,
                colors: emptyReportLayoutColors,
              }))
            }
            size="sm"
            variant="ghost"
          >
            {t("restoreColors")}
          </Button>
          <Button
            disabled={saving}
            onClick={cancel}
            size="sm"
            variant="outline"
          >
            {actions("cancel")}
          </Button>
          <Button disabled={saving} onClick={save} size="sm">
            {t("saveChanges")}
          </Button>
        </div>
      )}
      {(exportError || layoutError) && (
        <p className="text-destructive text-sm" role="alert">
          {exportError ?? layoutError}
        </p>
      )}
      <Tabs
        onValueChange={(value) => {
          const next = reportTabs.find((key) => key === value)
          if (next) {
            setExpanded(null)
            setFilters({ tab: next })
          }
        }}
        value={tab}
      >
        <TabsList
          activateOnFocus
          aria-label={t("title")}
          className="w-full max-w-full px-3 sm:w-fit [&>div]:grid [&>div]:grid-cols-2 [&>div]:gap-x-3 [&>div]:gap-y-0 sm:[&>div]:flex sm:[&>div]:gap-5"
        >
          {reportTabs.map((key) => (
            <TabsTrigger
              className="whitespace-normal py-2 sm:whitespace-nowrap"
              key={key}
              value={key}
            >
              {tabs[key]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent className="min-w-0" value={tab}>
          {!valid && (
            <div role="alert">
              {t("invalidRange")}{" "}
              <Button
                onClick={() => setFilters({ from: null, to: null })}
                variant="link"
              >
                {t("resetView")}
              </Button>
            </div>
          )}
          {valid && query.isError && (
            <div role="alert">
              {t(intelligenceErrorKey(query.error))}{" "}
              <Button onClick={() => query.refetch()} variant="link">
                {t("reload")}
              </Button>
            </div>
          )}
          {valid && query.isPending && <Skeleton className="h-40" />}
          <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((card, index) => {
              const large =
                card.rows.length > 0 ||
                card.basis === "series" ||
                card.basis === "breakdown" ||
                card.id === "B4"
              const tileClass = large
                ? "min-w-0 gap-3 py-4 lg:col-span-2"
                : "min-w-0 gap-3 py-4"
              return (
                <CardContainer
                  className={`${
                    card.id === "B4"
                      ? "col-span-full min-w-0 gap-3 py-4"
                      : tileClass
                  } ${focused === card.id ? "ring-2 ring-primary" : ""}`}
                  key={card.id}
                >
                  <div className="flex items-start justify-between gap-1 px-4">
                    <div className="flex min-w-0 items-center gap-1">
                      <h2 className="font-medium text-sm">{labels[card.id]}</h2>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              aria-label={hints[card.id]}
                              className="size-6 text-muted-foreground"
                              size="icon"
                              variant="ghost"
                            />
                          }
                        >
                          <Info />
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs">
                          {hints[card.id]}
                        </TooltipContent>
                      </Tooltip>
                    </div>
                    {draft ? (
                      <div className="flex shrink-0">
                        <Button
                          aria-label={t("moveUp")}
                          className="size-7"
                          disabled={index === 0}
                          onClick={() => move(card.id, -1)}
                          size="icon"
                          variant="ghost"
                        >
                          <ArrowLeft />
                        </Button>
                        <Button
                          aria-label={t("moveDown")}
                          className="size-7"
                          disabled={index === cards.length - 1}
                          onClick={() => move(card.id, 1)}
                          size="icon"
                          variant="ghost"
                        >
                          <ArrowRight />
                        </Button>
                        <Button
                          aria-label={t("hideReport")}
                          className="size-7"
                          onClick={() =>
                            customize((current) => ({
                              ...current,
                              hidden: [...current.hidden, card.id],
                            }))
                          }
                          size="icon"
                          variant="ghost"
                        >
                          <X />
                        </Button>
                      </div>
                    ) : (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              aria-label={actions("more")}
                              className="size-7 shrink-0"
                              size="icon"
                              variant="ghost"
                            />
                          }
                        >
                          <Ellipsis />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onClick={() => setExpanded(card.id)}
                          >
                            <Maximize />
                            {t("fullscreen")}
                          </DropdownMenuItem>
                          {canExport && (
                            <DropdownMenuItem
                              disabled={exporting}
                              onClick={() =>
                                exportCsv([card.id].filter(isReportId))
                              }
                            >
                              <Download />
                              {t("exportCsv")}
                            </DropdownMenuItem>
                          )}
                          {canCustomize && (
                            <DropdownMenuItem
                              onClick={() =>
                                customize((current) => current, card.id)
                              }
                            >
                              <Move />
                              {t("reorder")}
                            </DropdownMenuItem>
                          )}
                          {canCustomize && (
                            <DropdownMenuItem
                              onClick={() =>
                                customize((current) => ({
                                  ...current,
                                  hidden: [...current.hidden, card.id],
                                }))
                              }
                            >
                              <EyeOff />
                              {t("hideReport")}
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                  <ReportCard
                    card={card}
                    colors={colors}
                    days={days}
                    input={input}
                  />
                </CardContainer>
              )
            })}
          </div>
        </TabsContent>
      </Tabs>
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setExpanded(null)
          }
        }}
        open={!!expanded}
      >
        {expanded && (
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{labels[expanded.id]}</DialogTitle>
            </DialogHeader>
            <ReportCard
              card={expanded}
              colors={colors}
              days={days}
              expanded
              input={input}
            />
          </DialogContent>
        )}
      </Dialog>
      <Dialog onOpenChange={setColorsOpen} open={colorsOpen && !!draft}>
        {draft && (
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t("chartColors")}</DialogTitle>
            </DialogHeader>
            {(
              [
                ["outcomes", outcomeColors, outcomes],
                ["sentiments", sentimentColors, sentiment],
              ] as const
            ).map(([group, defaults, names]) => (
              <div className="space-y-2" key={group}>
                {[...defaults.keys()].map((key) => (
                  <ColorRow
                    color={colors[group].get(key) ?? ""}
                    key={key}
                    label={t(names[key as keyof typeof names])}
                    onChange={(value) =>
                      customize((current) => {
                        const next = { ...current.colors[group] }
                        if (value) {
                          Object.assign(next, { [key]: value })
                        } else {
                          Reflect.deleteProperty(next, key)
                        }
                        return {
                          ...current,
                          colors: { ...current.colors, [group]: next },
                        }
                      })
                    }
                    value={
                      (draft.colors[group] as Record<string, string>)[key] ?? ""
                    }
                  />
                ))}
              </div>
            ))}
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}

/** One chart colour: a six-digit hex code with a preview swatch. */
function ColorRow({
  label,
  color,
  value,
  onChange,
}: {
  label: string
  color: string
  value: string
  onChange: (value: string | null) => void
}) {
  const [text, setText] = useState(value)
  return (
    <div className="flex items-center gap-2">
      <span
        aria-hidden
        className="size-5 shrink-0 rounded border"
        style={{ background: color }}
      />
      <span className="flex-1 text-sm">{label}</span>
      <Input
        aria-label={label}
        className="w-28 font-mono"
        maxLength={7}
        onChange={(event) => {
          const next = event.target.value.trim()
          setText(next)
          if (!next) {
            onChange(null)
          } else if (reportLayoutHex.safeParse(next).success) {
            onChange(next)
          }
        }}
        placeholder="#RRGGBB"
        value={text}
      />
    </div>
  )
}

type ReportFilters = Parameters<
  typeof client.conversationIntelligenceAPI.getReports
>[0]

function ReportCard({
  card,
  days,
  input,
  colors,
  expanded = false,
}: {
  card: Card
  days: string[]
  input: ReportFilters
  colors: { outcomes: Map<string, string>; sentiments: Map<string, string> }
  expanded?: boolean
}) {
  const t = useTranslations("conversationIntelligence")
  const locale = useLocale()
  const format = useFormatter()

  const display = (value: number | null) =>
    card.unit === "hours" && value !== null && value > 0
      ? formatDuration(value * 3600, locale)
      : metricValue(
          value,
          card.unit,
          (n) => format.number(n, { maximumFractionDigits: 2 }),
          (n) => t("hours", { count: n }),
        )
  const current = card.basis === "current"
  const findings = card.id === "B4"
  const [visible, setVisible] = useState(25)
  const keys = new Map<string, number>()
  const rows = card.rows.map((row) => {
    const key = JSON.stringify([row.label, row.series])
    const occurrence = (keys.get(key) ?? 0) + 1
    keys.set(key, occurrence)
    return {
      key: `${key}-${occurrence}`,
      ...row,
      category: row.label,
      label: reportLabel(t, card.id, row.label),
      series: row.series ? reportLabel(t, card.id, row.series) : null,
    }
  })
  const series = card.basis === "series"
  if (series) {
    rows.sort((a, b) => a.label.localeCompare(b.label))
  }
  const chart = rows.length > 0 && !findings
  const groups = Map.groupBy(rows, (row) => row.label)

  const change = card.change
  let changeText: string | null = null
  if (change.kind === "points" && change.value !== null) {
    const sign = change.value > 0 ? "+" : ""
    changeText = t("pointsChange", {
      value: `${sign}${format.number(change.value, { maximumFractionDigits: 1 })}`,
    })
  } else if (change.kind === "percent" && change.value !== null) {
    changeText = formatChangePercent(change.value, locale)
  } else if (change.kind === "new") {
    changeText = t("changeNew")
  }
  const comparison = changeText ? (
    <span title={`${t("previous")} ${display(card.previous)}`}>
      <strong className="text-foreground">{changeText}</strong>{" "}
      {t("vsPreviousPeriod")}
    </span>
  ) : (
    t("comparisonUnavailable")
  )
  function renderChart() {
    if (card.id === "O5" || card.id === "B2") {
      return (
        <ReportTrend
          colors={colors.sentiments}
          days={days}
          rows={card.rows}
          sentimentTrend={card.id === "B2"}
        />
      )
    }
    if (card.id === "B1" || card.id === "O6") {
      return (
        <DonutChart
          compact
          data={rows.map((row) => ({
            name: row.label,
            value: row.value ?? 0,
            color: (card.id === "B1" ? colors.sentiments : colors.outcomes).get(
              row.category,
            ),
          }))}
          valueLabel={reportLabels(t)[card.id] ?? t("outcome")}
        />
      )
    }
    if (card.id === "B3") {
      return <RankedIssues expanded={expanded} rows={rows} />
    }
    return (
      <BarChart
        categoricalColors={series}
        colorKeys={
          series
            ? [t("newItems"), t(card.id === "I7" ? "resolved" : "verified")]
            : undefined
        }
        data={(series ? days : [...groups.keys()]).map((name) => ({
          name: series
            ? format.dateTime(new Date(name), {
                day: "numeric",
                month: "short",
                timeZone: "UTC",
              })
            : name,
          value: (groups.get(name) ?? []).flatMap((row) =>
            row.value === null
              ? []
              : [
                  {
                    label: row.series ?? t("period"),
                    value: row.value,
                  },
                ],
          ),
        }))}
        locale={locale}
      />
    )
  }
  return (
    <>
      <div className="space-y-1 px-4">
        <p className="font-semibold text-2xl tabular-nums">
          {display(card.value)}
        </p>
        <p
          className="text-muted-foreground text-xs"
          title={t(current ? "currentHint" : "periodHint")}
        >
          {current ? t("current") : comparison}
        </p>
        {card.value === null && (
          <p className="text-muted-foreground text-xs">{t("noMeasurements")}</p>
        )}
        {!(findings || card.rows.length) &&
          (card.basis === "breakdown" || card.basis === "series") && (
            <p className="text-muted-foreground text-xs">
              {t("noRecords")} {t("tryAnotherRange")}
            </p>
          )}
      </div>
      {chart && (
        <div
          className={
            expanded
              ? "[&_[data-slot=chart]]:aspect-auto [&_[data-slot=chart]]:h-[50dvh] [&_[data-slot=chart]]:w-full"
              : "[&_[data-slot=chart]]:aspect-auto [&_[data-slot=chart]]:h-56 [&_[data-slot=chart]]:w-full"
          }
        >
          <ChartCardProvider>{renderChart()}</ChartCardProvider>
        </div>
      )}
      {findings && <FindingsTable input={input} />}
      {!!rows.length && !findings && expanded && (
        <div className="px-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  {card.id === "O7" ? t("analysisCoverage") : t("title")}
                </TableHead>
                <TableHead>{t("outcome")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, visible).map((row) => (
                <TableRow key={row.key}>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                    {row.label}
                    {row.series && ` · ${row.series}`}
                  </TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                    {display(row.value)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {visible < card.rows.length && (
            <Button onClick={() => setVisible(visible + 25)} variant="outline">
              {t("loadMore")}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

function FindingsTable({ input }: { input: ReportFilters }) {
  const { workspaceId } = input
  const t = useTranslations("conversationIntelligence")
  const fields = useTranslations("fields")
  const columns = {
    contactId: fields("contact.label"),
    findingTitle: t("finding"),
    label: t("explanation"),
    series: t("nextAction"),
  } as const

  const [sort, setSort] = useState<{
    column: keyof typeof columns
    ascending: boolean
  } | null>(null)
  const direction = sort?.ascending ? "ascending" : "descending"
  const query = useInfiniteQuery(
    orpc.conversationIntelligenceAPI.listFindings.infiniteOptions({
      input: (cursor: string | undefined) => ({
        ...input,
        cursor,
        limit: 25,
        sort: sort?.column,
        ascending: sort?.ascending,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      retry: false,
    }),
  )
  if (query.isPending) {
    return <Skeleton className="mx-4 h-40" />
  }
  if (query.isError) {
    return (
      <div className="px-4" role="alert">
        {t(intelligenceErrorKey(query.error))}
        <Button
          onClick={() =>
            query.isFetchNextPageError &&
            intelligenceErrorKey(query.error) !== "conflict"
              ? query.fetchNextPage()
              : query.refetch()
          }
          variant="link"
        >
          {t("reload")}
        </Button>
      </div>
    )
  }
  const rows = query.data.pages.flatMap((page) => page.rows)
  return (
    <div className="px-4">
      {rows.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              {(["contactId", "findingTitle", "label", "series"] as const).map(
                (column) => (
                  <TableHead
                    aria-sort={sort?.column === column ? direction : "none"}
                    key={column}
                  >
                    <Button
                      onClick={() =>
                        setSort({
                          column,
                          ascending: sort?.column !== column || !sort.ascending,
                        })
                      }
                      size="sm"
                      variant="ghost"
                    >
                      {columns[column]}
                      {sort?.column === column && !sort.ascending ? (
                        <ArrowDown />
                      ) : (
                        <ArrowUp />
                      )}
                    </Button>
                  </TableHead>
                ),
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.rowId}>
                <TableCell>
                  {row.conversationId && row.contactId ? (
                    <Link
                      className="text-primary hover:underline"
                      href={`/space/${workspaceId}/inbox?conversationId=${row.conversationId}`}
                    >
                      {row.contactName || row.contactId}
                    </Link>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                  {row.findingCode && row.findingCode in findingCodes && (
                    <span className="me-1 rounded border px-1 text-xs">
                      {t(
                        findingCodes[
                          row.findingCode as keyof typeof findingCodes
                        ],
                      )}
                    </span>
                  )}
                  {row.findingTitle ?? t("finding")}
                </TableCell>

                <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                  {row.label}
                </TableCell>
                <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                  {row.series ?? "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        !query.hasNextPage && (
          <p className="text-muted-foreground text-xs">
            {t("noRecords")} {t("tryAnotherRange")}
          </p>
        )
      )}
      {query.hasNextPage && (
        <Button
          disabled={query.isFetching}
          onClick={() => query.fetchNextPage()}
          variant="outline"
        >
          {t("loadMore")}
        </Button>
      )}
    </div>
  )
}
