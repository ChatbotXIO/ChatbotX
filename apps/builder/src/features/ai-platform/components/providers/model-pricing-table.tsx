"use client"

import {
  catalogFromEntries,
  costPicoUsd,
  defaultModelsFor,
  displayCreditPrice,
  firstEnableDefaults,
  milliCreditsToString,
  type PlatformAiCapability,
  type PlatformAiCatalogEntry,
  pricingBlock,
  retiringModelDate,
  toMilliCredits,
} from "@chatbotx.io/business/ai-platform/client"
import type {
  PlatformAiDefaultModels,
  PlatformAiModels,
  PlatformAiPricing,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import {
  platformAiModelNameSchema,
  platformAiProviderModelSchema,
} from "@chatbotx.io/database/partials"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  Loader2Icon,
  RotateCcwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { Fragment, useEffect, useId, useMemo, useState } from "react"
import { toast } from "sonner"
import { formatAiCredit } from "@/lib/ai-credit-format"
import { saveAiPlatformModelsAction } from "../../actions/save-models.action"
import {
  capabilityKeys,
  groupOf,
  type ModelGroup,
  type ModelType,
  modelGroupKeys,
  modelGroups,
  modelTypeKeys,
  modelTypes,
  typesOf,
} from "../../lib/model-types"
import { applyPricePreviews, pricingBlockKeys } from "../../lib/price-preview"
import { microToUsd, sellingPriceUsd, usdToMicro } from "../../lib/usd"
import type { AiPlatformScopeKind } from "../../schema/action"
import { AddModelDialog } from "./add-model-dialog"
import { PriceSuggestionsDialog } from "./price-suggestions-dialog"
import { SuggestModelsDialog } from "./suggest-models-dialog"

type ChargeType = "token" | "perCall" | "perMinute"

/** One catalog model as the admin edits it: prices are typed USD strings. */
type Row = {
  model: string
  /** Display name from the model lists, or the id. */
  label: string
  provider: PlatformAiProvider
  providerModel: string
  group: ModelGroup
  capabilities: PlatformAiCapability[]
  embedding: boolean
  enabled: boolean
  /** Marked for deletion: gone once the models are saved. */
  removed: boolean
  /** When the provider retires the model (`YYYY-MM-DD`). */
  retiresAt: string | null
  /** Capabilities this model becomes the default of when first enabled. */
  suggestedDefaultFor: PlatformAiCapability[]
  type: ChargeType
  input: string
  output: string
  perCall: string
}

/** A row as it would be saved, to compare with the saved state (unsaved changes). */
const savedShapeOf = (row: Row): string =>
  JSON.stringify({
    model: row.model,
    name: row.label,
    key: row.providerModel,
    removed: row.removed,
    enabled: row.enabled,
    pricing: pricingOf(row) ?? null,
  })

/**
 * The defaults the admin picked that still hold: the model is on and has the
 * capability. These are what gets saved; anything else falls back to the first
 * enabled model in catalog order.
 */
const explicitDefaultsOf = (
  rows: Row[],
  chosen: PlatformAiDefaultModels,
): PlatformAiDefaultModels => {
  const byModel = new Map(rows.map((row) => [row.model, row]))
  return Object.fromEntries(
    Object.entries(chosen)
      .filter(([capability, model]) => {
        const row = byModel.get(model)
        return (
          row?.enabled && row.capabilities.some((own) => own === capability)
        )
      })
      .sort(([a], [b]) => a.localeCompare(b)),
  )
}

/**
 * Keep saved units. New image models use total input/output token prices;
 * speech without compatible token rates can still use an explicit call price.
 */
const chargeTypeOf = (
  pricing: PlatformAiPricing | undefined,
  group: ModelGroup,
): ChargeType => {
  if (pricing) {
    return pricing.type === "embedding" ? "token" : pricing.type
  }
  return group === "speech" ? "perCall" : "token"
}

const rowsFor = (
  entries: readonly PlatformAiCatalogEntry[],
  saved: PlatformAiModels,
  savedOff: PlatformAiModels,
): Row[] => {
  const savedByModel = new Map(
    [...savedOff, ...saved].map((entry) => [entry.model, entry]),
  )
  const enabledModels = new Set(saved.map((entry) => entry.model))
  return entries.map((entry) => {
    const pricing = savedByModel.get(entry.model)?.pricing
    const group = groupOf(entry.capabilities)
    const row: Row = {
      model: entry.model,
      label: entry.name,
      provider: entry.provider,
      providerModel: entry.providerModel,
      group,
      capabilities: entry.capabilities,
      embedding: entry.capabilities.includes("embedding"),
      enabled:
        enabledModels.has(entry.model) && !retiringModelDate(entry.retiresAt),
      removed: false,
      retiresAt: entry.retiresAt,
      suggestedDefaultFor: entry.suggestedDefaultFor,
      type:
        !pricing &&
        entry.providerModel === "gpt-transcribe" &&
        entry.capabilities.includes("speechToText")
          ? "perMinute"
          : chargeTypeOf(pricing, group),
      input: "",
      output: "",
      perCall: "",
    }
    if (pricing?.type === "perMinute") {
      row.perCall = microToUsd(pricing.microUsdPerMinute)
    } else if (pricing?.type === "perCall") {
      row.perCall = microToUsd(pricing.microUsdPerCall)
    } else if (pricing) {
      row.input = microToUsd(pricing.inputMicroUsdPer1M)
      if (pricing.type === "token") {
        row.output = microToUsd(pricing.outputMicroUsdPer1M)
      }
    }
    return row
  })
}

/** The cost price a row stands for, or `undefined` while a price is invalid. */
const pricingOf = (row: Row): PlatformAiPricing | undefined => {
  if (row.embedding) {
    const input = usdToMicro(row.input)
    return input === undefined
      ? undefined
      : { type: "embedding", inputMicroUsdPer1M: input }
  }
  if (row.type === "perMinute") {
    const rate = usdToMicro(row.perCall)
    return rate === undefined
      ? undefined
      : { type: "perMinute", microUsdPerMinute: rate }
  }
  if (row.type === "perCall") {
    const perCall = usdToMicro(row.perCall)
    return perCall === undefined
      ? undefined
      : { type: "perCall", microUsdPerCall: perCall }
  }
  const input = usdToMicro(row.input)
  const output = usdToMicro(row.output)
  return input === undefined || output === undefined
    ? undefined
    : { type: "token", inputMicroUsdPer1M: input, outputMicroUsdPer1M: output }
}

/** One short chat turn; price units are declared on the group header. */
const EXAMPLE_INPUT_TOKENS = 1000
const EXAMPLE_OUTPUT_TOKENS = 200
const COLUMN_COUNT = 9

type ModelTypeFilter = ModelType | "all"

/** Problems the page summary counts: priced wrong, or a running provider that cannot chat. */
export type ModelTableIssues = {
  invalidModels: number
  noChatModel: boolean
}

/**
 * The provider's catalog models, grouped by kind (chat, embedding, image,
 * speech): on/off, cost price, selling price in credits, the credits of one
 * example call and what each model is the default for. Search and type
 * filters narrow the list; a bar pinned under the table counts unsaved
 * changes and errors, and can discard them. `onIssuesChange` reports the
 * problems to the page summary.
 */
export function ModelPricingTable({
  scopeKind,
  provider,
  isActive,
  entries,
  savedModels,
  savedDisabledModels,
  savedDefaults,
  expectedVersion,
  onDraftChange,
  pendingDisabledModels = [],
  markupBps,
  onIssuesChange,
}: {
  scopeKind: AiPlatformScopeKind
  provider: PlatformAiProvider
  isActive: boolean
  /** The provider's models in display order. */
  entries: PlatformAiCatalogEntry[]
  savedModels: PlatformAiModels
  savedDisabledModels: PlatformAiModels
  savedDefaults: PlatformAiDefaultModels
  expectedVersion: string
  onDraftChange?: (version: string | undefined) => void
  pendingDisabledModels?: string[]
  markupBps: number
  onIssuesChange?: (issues: ModelTableIssues) => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const router = useRouter()
  const [initialRows] = useState<Row[]>(() =>
    rowsFor(entries, savedModels, savedDisabledModels),
  )
  const [rows, setRows] = useState<Row[]>(initialRows)
  const [chosen, setChosen] = useState<PlatformAiDefaultModels>(savedDefaults)
  const [typeFilter, setTypeFilter] = useState<ModelTypeFilter>("all")
  const [onlyEnabled, setOnlyEnabled] = useState(false)
  const [search, setSearch] = useState("")
  const [saveError, setSaveError] = useState<string>()
  const onlyEnabledId = useId()

  const { execute, isPending } = useAction(
    saveAiPlatformModelsAction.bind(null, scopeKind),
    {
      onSuccess: () => {
        setSaveError(undefined)
        onDraftChange?.(undefined)
        toast.success(t("messages.savedSuccessfully"))
        router.refresh()
      },
      onError: ({ error }) => {
        setSaveError(error.serverError ?? t("aiPlatform.models.saveFailed"))
      },
    },
  )

  const invalidRows = rows.filter((row) => row.enabled && !pricingOf(row))
  const invalidCount = invalidRows.length
  const noChatModel =
    isActive &&
    !rows.some((row) => row.enabled && row.capabilities.includes("chat"))
  useEffect(() => {
    onIssuesChange?.({ invalidModels: invalidCount, noChatModel })
  }, [invalidCount, noChatModel, onIssuesChange])

  const explicitDefaults = explicitDefaultsOf(rows, chosen)
  const defaultsChanged =
    JSON.stringify(explicitDefaults) !==
    JSON.stringify(explicitDefaultsOf(initialRows, savedDefaults))
  const userUnsavedCount =
    rows.filter(
      (row, index) => savedShapeOf(row) !== savedShapeOf(initialRows[index]),
    ).length + (defaultsChanged ? 1 : 0)
  useEffect(() => {
    onDraftChange?.(userUnsavedCount > 0 ? expectedVersion : undefined)
  }, [onDraftChange, userUnsavedCount, expectedVersion])
  const unsavedCount = userUnsavedCount + pendingDisabledModels.length

  // The default of every capability as the runtime will resolve it.
  const defaults = useMemo(() => {
    const byModel = new Map<string, PlatformAiCapability[]>()
    const enabledModels = rows.filter((row) => row.enabled).map((r) => r.model)
    for (const [capability, model] of Object.entries(
      defaultModelsFor({
        catalog: catalogFromEntries(
          rows
            .filter((row) => !row.removed)
            .map((row, position) => ({
              provider,
              model: row.model,
              name: row.label,
              providerModel: row.providerModel,
              capabilities: row.capabilities,
              suggestedDefaultFor: row.suggestedDefaultFor,
              position,
              retiresAt: row.retiresAt,
            })),
        ),
        provider,
        enabledModels,
        preferred: chosen,
      }),
    ) as [PlatformAiCapability, string][]) {
      byModel.set(model, [...(byModel.get(model) ?? []), capability])
    }
    return byModel
  }, [rows, provider, chosen])

  const typeCounts = useMemo(() => {
    const counts = new Map<ModelType, number>()
    for (const row of rows) {
      for (const type of typesOf(row.capabilities)) {
        counts.set(type, (counts.get(type) ?? 0) + 1)
      }
    }
    return counts
  }, [rows])

  const query = search.trim().toLowerCase()
  const visibleRows = rows.filter(
    (row) =>
      (!onlyEnabled || row.enabled) &&
      (typeFilter === "all" ||
        typesOf(row.capabilities).includes(typeFilter)) &&
      (query === "" ||
        row.model.toLowerCase().includes(query) ||
        row.providerModel.toLowerCase().includes(query) ||
        row.label.toLowerCase().includes(query)),
  )
  const groupedRows = modelGroups
    .map((group) => ({
      group,
      rows: visibleRows.filter((row) => row.group === group),
    }))
    .filter((entry) => entry.rows.length > 0)

  const update = (model: string, patch: Partial<Row>) => {
    setSaveError(undefined)
    setRows((current) =>
      current.map((row) => (row.model === model ? { ...row, ...patch } : row)),
    )
  }

  // Switching a model on for the first time makes it the default of the
  // capabilities it was suggested for, unless another model already serves them.
  const toggle = (row: Row, enabled: boolean) => {
    update(row.model, { enabled })
    if (!enabled) {
      return
    }
    setChosen((current) =>
      firstEnableDefaults({
        entries,
        enabledModels: rows
          .filter((other) => other.enabled || other.model === row.model)
          .map((other) => other.model),
        previouslyEnabled: savedModels.map(({ model }) => model),
        preferred: explicitDefaultsOf(rows, current),
      }),
    )
  }

  /** Swaps a row with its visible neighbour of the same group. */
  const move = (model: string, direction: -1 | 1) => {
    setSaveError(undefined)
    setRows((current) => {
      const from = current.findIndex((row) => row.model === model)
      const group = current[from]?.group
      const step = direction
      let to = from + step
      while (
        current[to] &&
        (current[to]?.group !== group || current[to]?.removed)
      ) {
        to += step
      }
      if (from < 0 || !current[to]) {
        return current
      }
      const next = [...current]
      ;[next[from], next[to]] = [next[to] as Row, next[from] as Row]
      return next
    })
  }

  const save = () => {
    const initialByModel = new Map(initialRows.map((row) => [row.model, row]))
    const kept = rows.filter((row) => !row.removed)
    const edits = kept
      .filter((row) => {
        const before = initialByModel.get(row.model)
        return (
          before?.label !== row.label ||
          before?.providerModel !== row.providerModel
        )
      })
      .map((row) => ({
        model: row.model,
        name: row.label,
        providerModel: row.providerModel,
      }))
    const identityOk = edits.every(
      (edit) =>
        platformAiModelNameSchema.safeParse(edit.name).success &&
        platformAiProviderModelSchema.safeParse(edit.providerModel).success,
    )
    if (!identityOk) {
      setSaveError(t("aiPlatform.models.invalidIdentity"))
      return
    }
    const models: PlatformAiModels = []
    const disabledModels: PlatformAiModels = []
    for (const row of kept) {
      const pricing = pricingOf(row)
      const initial = initialByModel.get(row.model)
      const retained =
        !row.enabled &&
        initial &&
        JSON.stringify(pricingOf(initial)) === JSON.stringify(pricing)
      const blocked = !retained && pricing && pricingBlock(row, pricing)
      if (
        blocked &&
        (blocked === "wrongUnit" ||
          blocked === "modelReview" ||
          (row.enabled &&
            !(scopeKind === "reseller" && blocked === "embeddingUsage")))
      ) {
        setSaveError(`${row.label} · ${t(pricingBlockKeys[blocked])}`)
        return
      }
      if (row.enabled && !pricing) {
        setSaveError(t("aiPlatform.models.invalidPrice", { model: row.model }))
        return
      }
      // A switched-off model keeps its price only when it is complete.
      if (pricing) {
        ;(row.enabled ? models : disabledModels).push({
          model: row.model,
          pricing,
        })
      }
    }
    execute({
      expectedVersion,
      provider,
      models,
      disabledModels,
      defaultModels: explicitDefaults,
      edits,
      order: kept.map((row) => row.model),
      removedModels: rows.filter((row) => row.removed).map((row) => row.model),
    })
  }

  const discard = () => {
    setSaveError(undefined)
    setRows(initialRows)
    setChosen(savedDefaults)
  }

  /** The group's price unit when all its rows share one; `undefined` when mixed. */
  const unitOf = (groupRows: Row[]): string | undefined => {
    if (groupRows.some((row) => row.type === "perMinute")) {
      return groupRows.every((row) => row.type === "perMinute")
        ? t("aiPlatform.models.unitPerMinute")
        : undefined
    }
    const perCall = groupRows.filter(
      (row) => !row.embedding && row.type === "perCall",
    ).length
    if (perCall === 0) {
      return t("aiPlatform.models.unitPer1M")
    }
    return perCall === groupRows.length
      ? t("aiPlatform.models.unitPerCall")
      : undefined
  }

  const filterOptions: {
    value: ModelTypeFilter
    label: string
    count: number
  }[] = [
    {
      value: "all",
      label: t("aiPlatform.models.filterAll"),
      count: rows.length,
    },
    ...modelTypes
      .filter((type) => typeCounts.has(type))
      .map((type) => ({
        value: type,
        label: t(modelTypeKeys[type]),
        count: typeCounts.get(type) ?? 0,
      })),
  ]

  const firstInvalid = invalidRows[0]

  return (
    <div className="flex flex-col gap-3">
      {(saveError || noChatModel) && (
        <Alert variant={saveError ? "destructive" : "warning"}>
          <AlertTriangleIcon />
          <AlertTitle>{t("aiPlatform.models.issuesTitle")}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc ps-4">
              {saveError && (
                <li>
                  {saveError}{" "}
                  <Button
                    onClick={() => {
                      discard()
                      onDraftChange?.(undefined)
                      router.refresh()
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("aiPlatform.models.reload")}
                  </Button>
                </li>
              )}
              {noChatModel && <li>{t("aiPlatform.models.noChatModel")}</li>}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-64">
          <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t("aiPlatform.models.searchPlaceholder")}
            className="ps-8"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("aiPlatform.models.searchPlaceholder")}
            type="search"
            value={search}
          />
        </div>
        <ToggleGroup
          aria-label={t("aiPlatform.models.filterLabel")}
          className="w-auto flex-wrap"
          onValueChange={(values) => {
            const next = filterOptions.find(
              (option) => option.value === values[0],
            )
            if (next) {
              setTypeFilter(next.value)
            }
          }}
          value={[typeFilter]}
          variant="outline"
        >
          {filterOptions.map((option) => (
            <ToggleGroupItem
              className="w-auto flex-none gap-1.5 whitespace-nowrap px-3"
              key={option.value}
              value={option.value}
            >
              {option.label}
              <span className="text-muted-foreground text-xs tabular-nums">
                {format.number(option.count)}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex items-center gap-2">
          <Checkbox
            checked={onlyEnabled}
            id={onlyEnabledId}
            onCheckedChange={(checked) => setOnlyEnabled(checked === true)}
          />
          <Label htmlFor={onlyEnabledId}>
            {t("aiPlatform.models.onlyEnabled")}
          </Label>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          {t("aiPlatform.models.versionOrder")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <SuggestModelsDialog
            disabled={userUnsavedCount > 0}
            entries={entries}
            provider={provider}
            scopeKind={scopeKind}
          />
          <AddModelDialog
            disabled={userUnsavedCount > 0}
            provider={provider}
            scopeKind={scopeKind}
          />
          <PriceSuggestionsDialog
            onApply={(previews, selected) => {
              setSaveError(undefined)
              setRows((current) =>
                applyPricePreviews(current, previews, selected),
              )
            }}
            provider={provider}
            rows={rows.filter((row) => !row.removed)}
            scopeKind={scopeKind}
          />
        </div>
      </div>
      {userUnsavedCount > 0 && (
        <p className="text-muted-foreground text-xs">
          {t("aiPlatform.models.saveFirst")}
        </p>
      )}
      {rows.length === 0 && (
        <div className="flex flex-col items-center gap-1 rounded-md border border-dashed px-4 py-8 text-center">
          <p className="font-medium">{t("aiPlatform.models.emptyTitle")}</p>
          <p className="text-muted-foreground text-sm">
            {t("aiPlatform.models.emptyHint")}
          </p>
        </div>
      )}
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-12">
                {t("aiPlatform.models.enabled")}
              </TableHead>
              <TableHead className="min-w-48">
                {t("aiPlatform.models.model")}
              </TableHead>
              <TableHead className="w-28 text-end">
                {t("aiPlatform.models.costIn")}
              </TableHead>
              <TableHead className="w-28 text-end">
                {t("aiPlatform.models.costOut")}
              </TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.models.sellInput")}
              </TableHead>
              <TableHead className="text-end">
                {t("aiPlatform.models.sellOutput")}
              </TableHead>
              <TableHead>{t("aiPlatform.models.exampleCall")}</TableHead>
              <TableHead>{t("aiPlatform.models.defaultColumn")}</TableHead>
              <TableHead className="w-28">
                <span className="sr-only">{t("aiPlatform.models.remove")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groupedRows.length === 0 && (
              <TableRow>
                <TableCell
                  className="py-6 text-center text-muted-foreground"
                  colSpan={COLUMN_COUNT}
                >
                  {t("aiPlatform.models.emptyFilter")}
                </TableCell>
              </TableRow>
            )}
            {groupedRows.map(({ group, rows: groupRows }) => {
              const unit = unitOf(groupRows)
              return (
                <Fragment key={group}>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableCell
                      className="py-2 font-semibold text-primary text-xs uppercase tracking-wide"
                      colSpan={COLUMN_COUNT}
                    >
                      {unit
                        ? t("aiPlatform.models.groupWithUnit", {
                            group: t(modelGroupKeys[group]),
                            unit,
                          })
                        : t(modelGroupKeys[group])}
                    </TableCell>
                  </TableRow>
                  {groupRows.map((row, index) => (
                    <ModelRow
                      canMoveDown={index < groupRows.length - 1}
                      canMoveUp={index > 0}
                      canRemove={
                        !row.enabled &&
                        (defaults.get(row.model)?.length ?? 0) === 0 &&
                        !savedModels.some(({ model }) => model === row.model) &&
                        !pendingDisabledModels.includes(row.model) &&
                        !Object.values(savedDefaults).includes(row.model)
                      }
                      defaultFor={defaults.get(row.model) ?? []}
                      key={row.model}
                      markupBps={markupBps}
                      onChange={(patch) => update(row.model, patch)}
                      onMove={(direction) => move(row.model, direction)}
                      onPickDefault={(capability) =>
                        setChosen((current) => ({
                          ...current,
                          [capability]: row.model,
                        }))
                      }
                      onRemove={() =>
                        update(row.model, { removed: true, enabled: false })
                      }
                      onRestore={() =>
                        update(row.model, { removed: false, enabled: false })
                      }
                      onToggle={(enabled) => toggle(row, enabled)}
                      row={row}
                    />
                  ))}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </div>
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-md border bg-background/95 px-4 py-3 backdrop-blur">
        <span className="text-sm">
          <span className="font-medium">
            {unsavedCount > 0
              ? t("aiPlatform.models.unsavedChanges", { count: unsavedCount })
              : t("aiPlatform.models.noChanges")}
          </span>
          {firstInvalid && (
            <span className="text-destructive">
              {" · "}
              {t("aiPlatform.models.saveBarErrors", {
                count: invalidCount,
                model: firstInvalid.label,
              })}
            </span>
          )}
        </span>
        <div className="flex gap-2">
          <Button
            disabled={isPending || userUnsavedCount === 0}
            onClick={discard}
            type="button"
            variant="outline"
          >
            {t("aiPlatform.models.discard")}
          </Button>
          <Button
            disabled={isPending || unsavedCount === 0}
            onClick={save}
            type="button"
          >
            {isPending && <Loader2Icon className="size-4 animate-spin" />}
            {t("aiPlatform.models.save")}
          </Button>
        </div>
      </div>
    </div>
  )
}

function ModelRow({
  row,
  markupBps,
  defaultFor,
  canMoveUp,
  canMoveDown,
  canRemove,
  onChange,
  onMove,
  onToggle,
  onPickDefault,
  onRemove,
  onRestore,
}: {
  row: Row
  markupBps: number
  defaultFor: PlatformAiCapability[]
  canMoveUp: boolean
  canMoveDown: boolean
  canRemove: boolean
  onChange: (patch: Partial<Row>) => void
  onMove: (direction: -1 | 1) => void
  onToggle: (enabled: boolean) => void
  onPickDefault: (capability: PlatformAiCapability) => void
  onRemove: () => void
  onRestore: () => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const locale = useLocale()
  const pricing = row.removed ? undefined : pricingOf(row)
  const retiring = retiringModelDate(row.retiresAt)
  const blocked = pricing && pricingBlock(row, pricing)
  const invalid = row.enabled && !pricing
  const hasBillingUnitSelector = row.group === "speech" || row.group === "image"
  const priceCellLayout = cn(
    "grid gap-1",
    hasBillingUnitSelector &&
      "grid-rows-[1.25rem_2rem] [&>:last-child]:row-start-2",
  )
  const fixedUnit = !row.embedding && row.type !== "token"
  const inputKey = fixedUnit ? "perCall" : "input"
  const usd = (value: number) =>
    format.number(value, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 6,
    })
  const inputLabels = {
    token: t("aiPlatform.models.inputPer1M"),
    perCall: t("aiPlatform.models.perCall"),
    perMinute: t("aiPlatform.models.unitPerMinute"),
  }
  const quote = pricing && displayCreditPrice(pricing, markupBps)
  const { input: sellInput, output: sellOutput } = quote
    ? sellingPriceUsd(quote)
    : {}
  const exampleInput =
    sellInput === undefined
      ? undefined
      : sellInput * (fixedUnit ? 1 : EXAMPLE_INPUT_TOKENS / 1_000_000)
  const exampleOutput =
    sellOutput === undefined
      ? undefined
      : (sellOutput * EXAMPLE_OUTPUT_TOKENS) / 1_000_000
  const exampleTotal = (exampleInput ?? 0) + (exampleOutput ?? 0)
  const exampleCost =
    pricing &&
    costPicoUsd(pricing, {
      audioDurationMs: 60_000,
      inputTokens: EXAMPLE_INPUT_TOKENS,
      outputTokens: EXAMPLE_OUTPUT_TOKENS,
    })
  const exampleCredits = exampleCost
    ? milliCreditsToString(
        toMilliCredits(exampleCost.costPico, markupBps, exampleCost.divisor),
      )
    : undefined

  return (
    <TableRow
      className={cn(invalid && "bg-destructive/5", row.removed && "opacity-50")}
    >
      <TableCell>
        <Switch
          aria-label={row.label}
          checked={row.enabled}
          disabled={row.removed}
          onCheckedChange={onToggle}
        />
      </TableCell>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <Input
            aria-label={t("aiPlatform.models.editName", { model: row.model })}
            className="h-8 min-w-48 font-medium"
            maxLength={120}
            onChange={(event) => onChange({ label: event.target.value })}
            value={row.label}
          />
          <Input
            aria-label={t("aiPlatform.models.editKey", { model: row.model })}
            className="h-8 min-w-48 font-mono text-xs"
            maxLength={200}
            onChange={(event) =>
              onChange({
                providerModel: event.target.value,
                input: "",
                output: "",
                perCall: "",
              })
            }
            readOnly={row.embedding}
            title={
              row.embedding
                ? t("aiPlatform.models.embeddingKeyFixed")
                : undefined
            }
            value={row.providerModel}
          />
          {blocked && (
            <span className="whitespace-normal text-destructive text-xs">
              {t(pricingBlockKeys[blocked])}
            </span>
          )}
          {retiring && (
            <span className="text-destructive text-xs">
              {t("aiPlatform.models.retirementDate", { date: retiring })}
            </span>
          )}
          <span className="text-muted-foreground text-xs">
            {row.capabilities
              .map((capability) => t(capabilityKeys[capability]))
              .join(" · ")}
          </span>
        </div>
      </TableCell>
      <TableCell>
        <div className={priceCellLayout}>
          {hasBillingUnitSelector && (
            <select
              aria-label={`${row.label} · ${t("aiPlatform.models.billingUnit")}`}
              className="ms-auto h-5 max-w-full bg-transparent text-muted-foreground text-xs"
              disabled={row.removed}
              onChange={(event) =>
                onChange({
                  type: event.target.value as ChargeType,
                  input: "",
                  output: "",
                  perCall: "",
                })
              }
              value={row.type}
            >
              <option value="token">{t("aiPlatform.models.unitPer1M")}</option>
              <option value="perCall">
                {t("aiPlatform.models.unitPerCall")}
              </option>
              {(row.type === "perMinute" ||
                (row.provider === "openai" &&
                  row.providerModel === "gpt-transcribe" &&
                  row.capabilities.includes("speechToText"))) && (
                <option value="perMinute">
                  {t("aiPlatform.models.unitPerMinute")}
                </option>
              )}
            </select>
          )}
          <PriceInput
            label={inputLabels[row.type]}
            onChange={(value) => onChange({ [inputKey]: value })}
            row={row}
            value={row[inputKey]}
          />
        </div>
      </TableCell>
      <TableCell>
        <div className={priceCellLayout}>
          {fixedUnit || row.embedding ? (
            <span
              aria-hidden="true"
              className="ms-auto flex h-8 w-24 items-center justify-end rounded-md border border-dashed px-3 text-muted-foreground"
            >
              —
            </span>
          ) : (
            <PriceInput
              label={t("aiPlatform.models.outputPer1M")}
              onChange={(value) => onChange({ output: value })}
              row={row}
              value={row.output}
            />
          )}
        </div>
      </TableCell>
      <TableCell className="text-end font-semibold text-primary tabular-nums">
        {sellInput === undefined ? "—" : usd(sellInput)}
      </TableCell>
      <TableCell className="text-end font-semibold text-primary tabular-nums">
        {sellOutput === undefined ? "—" : usd(sellOutput)}
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs tabular-nums">
        {pricing && exampleInput !== undefined ? (
          <div className="space-y-0.5">
            {row.type === "perMinute" && <p>60 s</p>}
            {!fixedUnit && (
              <p>
                {t("aiPlatform.models.exampleInputUsd", {
                  tokens: format.number(EXAMPLE_INPUT_TOKENS),
                  price: usd(exampleInput),
                })}
              </p>
            )}
            {exampleOutput !== undefined && (
              <p>
                {t("aiPlatform.models.exampleOutputUsd", {
                  tokens: format.number(EXAMPLE_OUTPUT_TOKENS),
                  price: usd(exampleOutput),
                })}
              </p>
            )}
            <p>
              {t("aiPlatform.models.exampleTotalUsd", {
                price: usd(exampleTotal),
              })}
              {" → "}
              <strong className="text-primary">
                {t("aiPlatform.models.exampleCredits", {
                  credits:
                    exampleCredits === undefined
                      ? "—"
                      : formatAiCredit(exampleCredits, locale),
                })}
              </strong>
            </p>
          </div>
        ) : (
          <span
            className={invalid ? "text-destructive" : "text-muted-foreground"}
          >
            {invalid
              ? t("aiPlatform.models.unusable")
              : t("aiPlatform.models.off")}
          </span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1">
          {row.enabled &&
            row.capabilities.map((capability) => {
              const isDefault = defaultFor.includes(capability)
              return (
                <Button
                  aria-label={t("aiPlatform.models.setDefault", {
                    capability: t(capabilityKeys[capability]),
                    model: row.label,
                  })}
                  aria-pressed={isDefault}
                  className="h-6 px-2 text-xs"
                  key={capability}
                  onClick={() => onPickDefault(capability)}
                  size="sm"
                  type="button"
                  variant={isDefault ? "default" : "outline"}
                >
                  {isDefault && <CheckIcon className="size-3" />}
                  {t(capabilityKeys[capability])}
                </Button>
              )
            })}
        </div>
      </TableCell>
      <TableCell>
        <div className="flex items-center">
          <Button
            aria-label={t("aiPlatform.models.moveUp", { model: row.label })}
            disabled={!canMoveUp || row.removed}
            onClick={() => onMove(-1)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <ArrowUpIcon className="size-4" />
          </Button>
          <Button
            aria-label={t("aiPlatform.models.moveDown", { model: row.label })}
            disabled={!canMoveDown || row.removed}
            onClick={() => onMove(1)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <ArrowDownIcon className="size-4" />
          </Button>
          {row.removed ? (
            <Button
              aria-label={t("aiPlatform.models.restoreModel", {
                model: row.label,
              })}
              onClick={onRestore}
              size="icon"
              type="button"
              variant="ghost"
            >
              <RotateCcwIcon className="size-4" />
            </Button>
          ) : (
            <AlertDialog>
              <AlertDialogTrigger
                render={
                  <Button
                    aria-label={t("aiPlatform.models.removeModel", {
                      model: row.label,
                    })}
                    disabled={!canRemove}
                    size="icon"
                    title={
                      canRemove ? undefined : t("aiPlatform.errors.modelInUse")
                    }
                    type="button"
                    variant="ghost"
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                }
              />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {t("aiPlatform.models.removeModel", { model: row.label })}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {t("aiPlatform.models.removeHint")}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
                  <AlertDialogAction onClick={onRemove}>
                    {t("aiPlatform.models.remove")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </TableCell>
    </TableRow>
  )
}

/** One cost price cell: a USD amount typed by the admin (up to 6 decimals). */
function PriceInput({
  row,
  label,
  value,
  onChange,
}: {
  row: Row
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const t = useTranslations()
  const invalid = row.enabled && usdToMicro(value) === undefined
  return (
    <Input
      aria-invalid={invalid}
      aria-label={`${row.label} · ${label}`}
      className="ms-auto h-8 w-24 text-end"
      disabled={row.removed}
      inputMode="decimal"
      onChange={(event) => onChange(event.target.value)}
      placeholder={
        row.enabled
          ? t("aiPlatform.models.enterPrice")
          : t("aiPlatform.models.optionalPrice")
      }
      value={value}
    />
  )
}
