"use client"

import {
  type AiPlatformCredentialProvider,
  minDeductionMessagesFor,
  PLATFORM_AI_MAX_DEDUCTION_MESSAGES,
  type PlatformAiCapability,
  type PlatformAiPolicyRow,
  platformAiCatalogFor,
  platformAiManualModelProviders,
  platformAiSuggestedManualModels,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useRef, useState } from "react"

type ModelPolicyFieldsProps = {
  provider: AiPlatformCredentialProvider
  /** The saved policy the editor starts from. */
  rows: PlatformAiPolicyRow[]
  /** Called with the enabled rows and whether every enabled row is valid. */
  onChange: (rows: PlatformAiPolicyRow[], valid: boolean) => void
}

/** One editable line: a catalog row or a manually entered TypeSafe model. */
type DraftRow = {
  model: string
  label: string
  capability: PlatformAiCapability
  enabled: boolean
  deduction: string
}

const WHOLE_NUMBER = /^\d+$/

const rowKey = (row: { model: string; capability: PlatformAiCapability }) =>
  `${row.capability}:${row.model}`

const parseDeduction = (
  value: string,
  capability: PlatformAiCapability,
): number | undefined => {
  if (!WHOLE_NUMBER.test(value.trim())) {
    return
  }
  const parsed = Number(value)
  if (
    parsed < minDeductionMessagesFor(capability) ||
    parsed > PLATFORM_AI_MAX_DEDUCTION_MESSAGES
  ) {
    return
  }
  return parsed
}

const initialDraft = (
  provider: AiPlatformCredentialProvider,
  rows: PlatformAiPolicyRow[],
): DraftRow[] => {
  const saved = new Map(rows.map((row) => [rowKey(row), row]))
  const manualCapability = platformAiManualModelProviders[provider]
  if (manualCapability) {
    const suggested = (platformAiSuggestedManualModels[provider] ?? []).map(
      (model): DraftRow => {
        const row = saved.get(rowKey({ model, capability: manualCapability }))
        return {
          model,
          label: model,
          capability: manualCapability,
          enabled: Boolean(row),
          deduction: row ? String(row.deductionMessages) : "",
        }
      },
    )
    const suggestedKeys = new Set(suggested.map(rowKey))
    const others = rows
      .filter((row) => !suggestedKeys.has(rowKey(row)))
      .map(
        (row): DraftRow => ({
          model: row.model,
          label: row.model,
          capability: row.capability,
          enabled: true,
          deduction: String(row.deductionMessages),
        }),
      )
    return [...suggested, ...others]
  }
  return platformAiCatalogFor(provider).map((entry) => {
    const row = saved.get(rowKey(entry))
    return {
      model: entry.model,
      label: entry.label,
      capability: entry.capability,
      enabled: Boolean(row),
      deduction: row ? String(row.deductionMessages) : "",
    }
  })
}

/**
 * Which models of one platform credential workspaces may use, and the fixed
 * bot-message deduction per provider call. A controlled part of the key form:
 * it reports the policy through `onChange` and saves with the key, in one
 * request. Never shows or sends the API key.
 */
export function ModelPolicyFields({
  provider,
  rows,
  onChange,
}: ModelPolicyFieldsProps) {
  const t = useTranslations("platformAiProviders.modelPolicy")
  const [draft, setDraft] = useState<DraftRow[]>(() =>
    initialDraft(provider, rows),
  )
  const [bulkDeduction, setBulkDeduction] = useState("")

  const invalidKeys = useMemo(
    () =>
      new Set(
        draft
          .filter(
            (row) =>
              row.enabled &&
              parseDeduction(row.deduction, row.capability) === undefined,
          )
          .map(rowKey),
      ),
    [draft],
  )

  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  useEffect(() => {
    onChangeRef.current(
      draft
        .filter((row) => row.enabled)
        .flatMap((row) => {
          const deductionMessages = parseDeduction(
            row.deduction,
            row.capability,
          )
          return deductionMessages === undefined
            ? []
            : [
                {
                  model: row.model,
                  capability: row.capability,
                  deductionMessages,
                },
              ]
        }),
      invalidKeys.size === 0,
    )
  }, [draft, invalidKeys])

  const groups = useMemo(() => {
    const byCapability = new Map<PlatformAiCapability, DraftRow[]>()
    for (const row of draft) {
      byCapability.set(row.capability, [
        ...(byCapability.get(row.capability) ?? []),
        row,
      ])
    }
    return [...byCapability.entries()]
  }, [draft])

  const update = (key: string, patch: Partial<DraftRow>) =>
    setDraft((current) =>
      current.map((row) => (rowKey(row) === key ? { ...row, ...patch } : row)),
    )

  const enableAll = () => {
    const parsed = parseDeduction(bulkDeduction, "chat")
    if (parsed === undefined) {
      return
    }
    setDraft((current) =>
      current.map((row) => ({
        ...row,
        enabled: true,
        // Embedding runs one request per chunk: keep it free unless set.
        deduction:
          row.capability === "embedding"
            ? row.deduction || "0"
            : String(parsed),
      })),
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-end gap-2">
        <div className="flex flex-1 flex-col gap-1">
          <span className="font-medium text-sm">{t("bulk.label")}</span>
          <Input
            inputMode="numeric"
            min={1}
            onChange={(event) => setBulkDeduction(event.target.value)}
            placeholder={t("bulk.placeholder")}
            type="number"
            value={bulkDeduction}
          />
        </div>
        <Button
          disabled={parseDeduction(bulkDeduction, "chat") === undefined}
          onClick={enableAll}
          type="button"
          variant="outline"
        >
          {t("bulk.action")}
        </Button>
      </div>

      <div className="max-h-[50vh] space-y-4 overflow-y-auto pe-1">
        {groups.length === 0 && (
          <p className="text-muted-foreground text-sm">{t("empty")}</p>
        )}
        {groups.map(([capability, groupRows]) => (
          <section className="space-y-2" key={capability}>
            <h5 className="font-semibold text-sm">
              {t(`capabilities.${capability}`)}
            </h5>
            {(capability === "embedding" ||
              capability === "routerEvaluation") && (
              <p className="text-muted-foreground text-xs">
                {t(`unitWarnings.${capability}`)}
              </p>
            )}
            {groupRows.map((row) => {
              const key = rowKey(row)
              const invalid = invalidKeys.has(key)
              return (
                <div className="flex items-center gap-3" key={key}>
                  <Switch
                    aria-label={t("enableForWorkspaces")}
                    checked={row.enabled}
                    onCheckedChange={(checked) =>
                      update(key, { enabled: checked })
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{row.label}</div>
                    {row.label !== row.model && (
                      <div className="truncate text-muted-foreground text-xs">
                        {row.model}
                      </div>
                    )}
                  </div>
                  <div className="flex w-60 shrink-0 flex-col gap-1">
                    <Input
                      aria-invalid={invalid}
                      aria-label={t("deductionLabel")}
                      disabled={!row.enabled}
                      inputMode="numeric"
                      min={minDeductionMessagesFor(row.capability)}
                      onChange={(event) =>
                        update(key, { deduction: event.target.value })
                      }
                      placeholder={t("deductionLabel")}
                      type="number"
                      value={row.deduction}
                    />
                  </div>
                </div>
              )
            })}
          </section>
        ))}
      </div>
    </div>
  )
}
