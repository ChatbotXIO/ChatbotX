"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useInfiniteQuery } from "@tanstack/react-query"
import { SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  type ListWebsiteSourcesResponse,
  WEBSITE_SOURCES_MAX_SEARCH_LENGTH,
} from "@/features/conversations/schema/website-sources"
import { useWorkspaceId } from "@/hooks/routing"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"
import {
  MAX_WEBSITE_URL_LENGTH,
  websiteLinkLength,
  websiteLinkLengthWith,
} from "../../lib/conversation-filter-url"
import {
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

const PAGE_SIZE = 30

type ReferenceType = ListWebsiteSourcesResponse["data"][number]["referenceType"]

/** Which draft list and which texts a kind of website value uses. */
const WEBSITE_KINDS = {
  webPage: {
    field: "websiteUrls",
    labelKey: "inboxFilters.source.website.pages",
    searchKey: "inboxFilters.source.website.searchPages",
    hintKey: "inboxFilters.source.website.searchPagesHint",
    emptyKey: "inboxFilters.source.website.noPages",
  },
  webParam: {
    field: "websiteParams",
    labelKey: "inboxFilters.source.website.params",
    searchKey: "inboxFilters.source.website.searchParams",
    hintKey: "inboxFilters.source.website.searchParamsHint",
    emptyKey: "inboxFilters.source.website.noParams",
  },
} as const satisfies Record<
  ReferenceType,
  {
    field: "websiteUrls" | "websiteParams"
    labelKey: string
    searchKey: string
    hintKey: string
    emptyKey: string
  }
>

const REFERENCE_TYPES = Object.keys(WEBSITE_KINDS) as ReferenceType[]

type SourceWebsitePanelProps = {
  draft: SourceDraft
  /** Whether applying changes something: a value is picked or one is applied (the Ads and Website tabs apply together). */
  canApply: boolean
  /** Whether applying turns off the Comments filters. */
  replacesComments: boolean
  /** Whether applying turns off the Reviews filter. */
  replacesReviews: boolean
  onDraft: (patch: Partial<SourceDraft>) => void
  /** Applies both direct-chat tabs, Ads and Website. */
  onApply: () => void
}

/**
 * The Website tab of the source filter: the pages and campaign parameters
 * visitors came through, one kind browsed at a time, but chosen together: pages
 * and parameters are one set under one "A or B" / "A and B" and one "Contains"
 * / "Originated from". The search matches the start of the value.
 */
export function SourceWebsitePanel({
  draft,
  canApply,
  onApply,
  onDraft,
  replacesComments,
  replacesReviews,
}: SourceWebsitePanelProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const [referenceType, setReferenceType] = useState<ReferenceType>("webPage")
  const [search, setSearch] = useState("")
  const debouncedSearch = useDebouncedValue(
    search.trim(),
    SOURCE_SEARCH_DEBOUNCE_MS,
  )
  const kind = WEBSITE_KINDS[referenceType]
  const sources = useInfiniteQuery(
    orpc.conversationsAPI.listWebsiteSourcesAuthenticatedAPI.infiniteOptions({
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      initialPageParam: undefined as string | undefined,
      input: (cursor: string | undefined) => ({
        cursor,
        perPage: PAGE_SIZE,
        referenceType,
        search: debouncedSearch || undefined,
        workspaceId,
      }),
    }),
  )
  const rows = sources.data?.pages.flatMap((page) => page.data) ?? []
  const count = draftValueCount(draft, "website")
  const limit = valueLimit(draft.websiteMatch)
  const isAtLimit = count >= limit
  const selected = draft[kind.field]
  // The pages chosen must fit in the page's own address, so a reload or a
  // shared link keeps them: a row that would not fit cannot be added.
  const linkLength = websiteLinkLength(draft.websiteUrls, draft.websiteParams)
  const isOverLink = (value: string) =>
    !selected.includes(value) &&
    websiteLinkLengthWith(linkLength, kind.field, value) >
      MAX_WEBSITE_URL_LENGTH
  const hasRowsOverLink = rows.some((row) => isOverLink(row.value))

  const toggle = (value: string) => {
    const next = selected.includes(value)
      ? selected.filter((current) => current !== value)
      : [...selected, value]
    onDraft(
      referenceType === "webPage"
        ? { websiteUrls: next }
        : { websiteParams: next },
    )
  }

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
          onClear={() => onDraft({ websiteUrls: [], websiteParams: [] })}
          summary={t("inboxFilters.source.valuesSelected", { count })}
        >
          <Button disabled={!canApply} onClick={onApply} type="button">
            {t("actions.filter")}
          </Button>
        </SourceFooter>
      }
    >
      <ChoiceGroup<ReferenceType>
        label={t("inboxFilters.source.website.kind")}
        onChange={setReferenceType}
        options={REFERENCE_TYPES.map((type) => ({
          value: type,
          label: t(WEBSITE_KINDS[type].labelKey),
        }))}
        value={referenceType}
      />
      <div className="relative">
        <SearchIcon
          aria-hidden
          className="absolute start-2.5 top-2.5 size-4 text-muted-foreground"
        />
        <Input
          aria-label={t(kind.searchKey)}
          className="ps-8"
          maxLength={WEBSITE_SOURCES_MAX_SEARCH_LENGTH}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t(kind.searchKey)}
          value={search}
        />
      </div>
      <p className="text-muted-foreground text-xs">{t(kind.hintKey)}</p>
      <div className="max-h-48 min-h-28 shrink-0 overflow-y-auto">
        <PickerBody
          emptyText={
            debouncedSearch
              ? t("inboxFilters.source.website.noMatch")
              : t(kind.emptyKey)
          }
          hasNextPage={sources.hasNextPage}
          isEmpty={rows.length === 0}
          isError={sources.isError}
          isFetchingNextPage={sources.isFetchingNextPage}
          isPending={sources.isPending}
          onLoadMore={() => sources.fetchNextPage()}
          onRetry={() => sources.refetch()}
        >
          {rows.map((row) => (
            <OptionRow
              checked={selected.includes(row.value)}
              disabled={
                (isAtLimit && !selected.includes(row.value)) ||
                isOverLink(row.value)
              }
              key={row.id}
              onCheckedChange={() => toggle(row.value)}
            >
              <span className="min-w-0 flex-1 truncate" title={row.value}>
                {row.value}
              </span>
            </OptionRow>
          ))}
        </PickerBody>
      </div>
      {hasRowsOverLink && (
        <p className="text-muted-foreground text-xs">
          {t("inboxFilters.source.website.linkLimit")}
        </p>
      )}
      <SelectedValues
        items={[...draft.websiteUrls, ...draft.websiteParams].map((value) => ({
          value,
          label: value,
        }))}
        onRemove={(value) =>
          onDraft({
            websiteUrls: draft.websiteUrls.filter((url) => url !== value),
            websiteParams: draft.websiteParams.filter(
              (param) => param !== value,
            ),
          })
        }
      />
      <MatchControls
        match={draft.websiteMatch}
        onMatch={(websiteMatch) => onDraft({ websiteMatch })}
        onRelation={(websiteRelation) => onDraft({ websiteRelation })}
        relation={draft.websiteRelation}
        valueCount={count}
      />
    </SourcePanel>
  )
}
