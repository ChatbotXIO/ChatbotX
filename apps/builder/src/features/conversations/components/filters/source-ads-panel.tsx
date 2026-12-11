"use client"

import {
  type ContactActivityAdProvider,
  contactActivityAdProviders,
  isPositiveBigint,
  MAX_ACTIVITY_SEARCH_LENGTH,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { useFilterValueLabels } from "@/features/contact-filter/components/use-filter-value-labels"
import { useWorkspaceId } from "@/hooks/routing"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"
import {
  type AdChoice,
  draftValueCount,
  type SourceDraft,
  valueLimit,
} from "../../lib/source-filters"
import { OptionRow } from "./filter-rows"
import {
  ChoiceGroup,
  MatchControls,
  PickerBody,
  SelectedValues,
  SOURCE_SEARCH_DEBOUNCE_MS,
  SourceFooter,
  SourcePanel,
} from "./source-filter-parts"

type SourceAdsPanelProps = {
  draft: SourceDraft
  /** Whether applying changes something: an ad or platform is picked, or one is applied (the Ads and Website tabs apply together). */
  canApply: boolean
  /** Whether applying turns off the Comments filters. */
  replacesComments: boolean
  /** Whether applying turns off the Reviews filter. */
  replacesReviews: boolean
  onDraft: (patch: Partial<SourceDraft>) => void
  /** Applies both direct-chat tabs, Ads and Website. */
  onApply: () => void
}

const toggled = <T extends string>(values: readonly T[], value: T): T[] =>
  values.includes(value)
    ? values.filter((current) => current !== value)
    : [...values, value]

/**
 * The Ads tab of the source filter: the ads customers came from (picked from
 * the recent ones the contact filter lists too, searched by id or headline) or
 * an ad platform, "A or B" / "A and B", and "Contains" / "Originated from". An
 * ad and a platform are never combined, so the draft keeps both lists but only
 * the chosen one is applied.
 */
export function SourceAdsPanel({
  draft,
  canApply,
  onApply,
  onDraft,
  replacesComments,
  replacesReviews,
}: SourceAdsPanelProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const [search, setSearch] = useState("")
  const debouncedSearch = useDebouncedValue(
    search.trim(),
    SOURCE_SEARCH_DEBOUNCE_MS,
  )
  const isAdChoice = draft.adChoice === "adIds"
  const ads = useQuery({
    ...orpc.contactFilterAPI.listActivityValueOptionsAPI.queryOptions({
      input: {
        workspaceId,
        source: "ads",
        search: debouncedSearch || undefined,
      },
      // Keep the previous page on screen while a new search loads.
      placeholderData: keepPreviousData,
      // No mutation invalidates this key, and an ad that just arrived must be pickable.
      staleTime: 0,
    }),
    enabled: isAdChoice,
  })
  const rows = ads.data?.data ?? []
  const count = draftValueCount(draft, "ads")
  const limit = valueLimit(draft.adMatch)
  const isAtLimit = count >= limit
  // Every ad this tab has shown keeps its name after the search changes; only an
  // id never listed (one from a shared link) is looked up by id.
  const knownLabels = useRef(new Map<string, string>())
  for (const ad of rows) {
    knownLabels.current.set(ad.value, ad.label)
  }
  const resolved = useFilterValueLabels([
    {
      field: "clickedAd",
      value: draft.adIds.filter((id) => !knownLabels.current.has(id)),
    },
  ])
  const labelOf = (id: string): string =>
    knownLabels.current.get(id) ??
    resolved?.ads.find((ad) => ad.id === id)?.name ??
    id
  // An ad older than the recent ones is still a valid value: offer the id that was typed.
  const typedId =
    isPositiveBigint(debouncedSearch) &&
    !rows.some((ad) => ad.value === debouncedSearch) &&
    !draft.adIds.includes(debouncedSearch)
      ? debouncedSearch
      : null
  const providerLabel = (provider: ContactActivityAdProvider) =>
    t(`condition.fields.adProviders.${provider}`)

  return (
    <SourcePanel
      footer={
        <SourceFooter
          canClear={count > 0}
          notes={[
            ...(isAtLimit
              ? [t("inboxFilters.source.valueLimit", { max: limit })]
              : []),
            ...(replacesComments
              ? [t("inboxFilters.source.replacesComments")]
              : []),
            ...(replacesReviews
              ? [t("inboxFilters.source.replacesReviews")]
              : []),
          ]}
          onClear={() =>
            onDraft(isAdChoice ? { adIds: [] } : { adProviders: [] })
          }
          summary={t("inboxFilters.source.valuesSelected", { count })}
        >
          <Button disabled={!canApply} onClick={onApply} type="button">
            {t("actions.filter")}
          </Button>
        </SourceFooter>
      }
    >
      <ChoiceGroup<AdChoice>
        label={t("inboxFilters.source.ads.choice")}
        onChange={(adChoice) => {
          // "A and B" picked on the other choice may not fit this one's values:
          // fall back to "A or B" visibly instead of applying a match the URL drops.
          const next = { ...draft, adChoice }
          const fitsAll =
            draftValueCount(next, "ads") <= valueLimit("all") ||
            draft.adMatch !== "all"
          onDraft(fitsAll ? { adChoice } : { adChoice, adMatch: "any" })
        }}
        options={[
          { value: "adIds", label: t("inboxFilters.source.ads.byAd") },
          {
            value: "adProviders",
            label: t("inboxFilters.source.ads.byPlatform"),
          },
        ]}
        value={draft.adChoice}
      />
      <p className="text-muted-foreground text-xs">
        {t("inboxFilters.source.ads.exclusive")}
      </p>
      {isAdChoice && (
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="absolute start-2.5 top-2.5 size-4 text-muted-foreground"
          />
          <Input
            aria-label={t("inboxFilters.source.ads.search")}
            className="ps-8"
            maxLength={MAX_ACTIVITY_SEARCH_LENGTH}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("inboxFilters.source.ads.search")}
            value={search}
          />
        </div>
      )}
      <div className="max-h-56 min-h-28 shrink-0 overflow-y-auto">
        {isAdChoice ? (
          <PickerBody
            emptyText={
              debouncedSearch
                ? t("inboxFilters.source.ads.noMatch")
                : t("inboxFilters.source.ads.empty")
            }
            isEmpty={rows.length === 0 && !typedId}
            isError={ads.isError}
            isPending={ads.isPending}
            onRetry={() => ads.refetch()}
          >
            {rows.map((ad) => (
              <OptionRow
                checked={draft.adIds.includes(ad.value)}
                disabled={isAtLimit && !draft.adIds.includes(ad.value)}
                key={ad.value}
                onCheckedChange={() =>
                  onDraft({ adIds: toggled(draft.adIds, ad.value) })
                }
              >
                <span className="min-w-0 flex-1 truncate" title={ad.label}>
                  {ad.label}
                </span>
              </OptionRow>
            ))}
            {typedId && (
              <Button
                className="justify-start"
                disabled={isAtLimit}
                onClick={() => onDraft({ adIds: [...draft.adIds, typedId] })}
                type="button"
                variant="ghost"
              >
                {t("inboxFilters.source.ads.useId", { id: typedId })}
              </Button>
            )}
          </PickerBody>
        ) : (
          <div className="flex flex-col gap-1">
            {contactActivityAdProviders.options.map((provider) => (
              <OptionRow
                checked={draft.adProviders.includes(provider)}
                key={provider}
                onCheckedChange={() =>
                  onDraft({
                    adProviders: toggled(draft.adProviders, provider),
                  })
                }
              >
                {providerLabel(provider)}
              </OptionRow>
            ))}
          </div>
        )}
      </div>
      <SelectedValues
        items={
          isAdChoice
            ? draft.adIds.map((id) => ({
                value: id,
                label: labelOf(id),
                title: labelOf(id),
              }))
            : draft.adProviders.map((provider) => ({
                value: provider,
                label: providerLabel(provider),
              }))
        }
        onRemove={(value) =>
          onDraft(
            isAdChoice
              ? { adIds: draft.adIds.filter((id) => id !== value) }
              : {
                  adProviders: draft.adProviders.filter(
                    (provider) => provider !== value,
                  ),
                },
          )
        }
      />
      <MatchControls
        match={draft.adMatch}
        onMatch={(adMatch) => onDraft({ adMatch })}
        onRelation={(adRelation) => onDraft({ adRelation })}
        relation={draft.adRelation}
        valueCount={count}
      />
    </SourcePanel>
  )
}
