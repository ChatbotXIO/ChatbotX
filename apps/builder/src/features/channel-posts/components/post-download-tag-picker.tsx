"use client"

import { MAX_EXPORT_TAG_FILTERS } from "@chatbotx.io/business/channel-post/export-columns"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query"
import { CheckIcon, Loader2Icon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import {
  COMPOSER_TAG_PAGE_SIZE,
  COMPOSER_TAG_SEARCH_DEBOUNCE_MS,
  nextTagPageParam,
} from "@/features/messages/lib/composer-tag-grid"
import { TOUCH_HEIGHT } from "@/features/social-posts/lib/segment-styles"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"

/** A tag picked in the export dialog; the name is kept so a chip stays after the search moves on. */
export type PickedExportTag = { id: string; name: string }

/**
 * Picks the tags an export filters by. Tags load a page at a time from the
 * server-side search (names only, no contact counts), so a workspace with
 * thousands of tags (a Messenger `ad_id.*` label per ad) stays light. Every
 * tag is listed here, including the per-ad labels the Inbox grid hides. At
 * most {@link MAX_EXPORT_TAG_FILTERS} tags can be picked.
 */
export const PostDownloadTagPicker = ({
  onChange,
  picked,
  workspaceId,
}: {
  onChange: (next: PickedExportTag[]) => void
  picked: readonly PickedExportTag[]
  workspaceId: string
}) => {
  const t = useTranslations()
  const searchId = useId()
  const [searchText, setSearchText] = useState("")
  const search = useDebouncedValue(
    searchText.trim(),
    COMPOSER_TAG_SEARCH_DEBOUNCE_MS,
  )

  const query = useInfiniteQuery({
    ...orpc.tagsAPI.privateListWorkspaceTagOptionsAPI.infiniteOptions({
      getNextPageParam: nextTagPageParam,
      initialPageParam: 1,
      input: (page: number) => ({
        name: search || undefined,
        page,
        perPage: COMPOSER_TAG_PAGE_SIZE,
        workspaceId,
      }),
    }),
    // Keep the list on screen while a new search loads.
    placeholderData: keepPreviousData,
  })

  const pickedIds = new Set(picked.map((tag) => tag.id))
  const isAtCap = picked.length >= MAX_EXPORT_TAG_FILTERS
  const options = (query.data?.pages ?? []).flatMap((page) => page.data)

  const toggle = (tag: PickedExportTag): void => {
    if (pickedIds.has(tag.id)) {
      onChange(picked.filter((item) => item.id !== tag.id))
    } else if (!isAtCap) {
      onChange([...picked, { id: tag.id, name: tag.name }])
    }
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={searchId}>{t("posts.export.dialog.tags")}</Label>

      {picked.length > 0 ? (
        <ul
          aria-label={t("posts.export.dialog.tags")}
          className="flex flex-wrap gap-1"
        >
          {picked.map((tag) => (
            <li key={tag.id}>
              <Button
                aria-pressed
                className={TOUCH_HEIGHT}
                onClick={() => toggle(tag)}
                size="sm"
                type="button"
                variant="secondary"
              >
                {tag.name}
                <XIcon aria-hidden className="size-3" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      <Input
        aria-label={t("composerTags.searchLabel")}
        className="h-8"
        id={searchId}
        onChange={(event) => setSearchText(event.target.value)}
        placeholder={t("composerTags.searchPlaceholder")}
        type="search"
        value={searchText}
      />

      {query.isPending ? (
        <p className="flex items-center gap-2 text-muted-foreground text-xs">
          <Loader2Icon className="size-3 animate-spin" />
          {t("posts.export.dialog.tagsLoading")}
        </p>
      ) : null}
      {query.isError ? (
        <div className="flex items-center gap-2 text-destructive text-xs">
          <span>{t("composerTags.loadError")}</span>
          <Button
            className={TOUCH_HEIGHT}
            onClick={() => query.refetch()}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("actions.retry")}
          </Button>
        </div>
      ) : null}
      {query.isSuccess && options.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          {search ? t("composerTags.noMatch") : t("posts.export.dialog.noTags")}
        </p>
      ) : null}

      {options.length > 0 ? (
        <ul className="flex max-h-40 flex-wrap gap-1 overflow-y-auto">
          {options.map((tag) => {
            const isPicked = pickedIds.has(tag.id)
            return (
              <li key={tag.id}>
                <Button
                  aria-pressed={isPicked}
                  className={TOUCH_HEIGHT}
                  disabled={isAtCap && !isPicked}
                  onClick={() => toggle(tag)}
                  size="sm"
                  type="button"
                  variant={isPicked ? "secondary" : "outline"}
                >
                  {isPicked ? (
                    <CheckIcon aria-hidden className="size-3" />
                  ) : null}
                  {tag.name}
                </Button>
              </li>
            )
          })}
        </ul>
      ) : null}

      {query.hasNextPage ? (
        <Button
          className={TOUCH_HEIGHT}
          disabled={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
          size="sm"
          type="button"
          variant="ghost"
        >
          {query.isFetchingNextPage ? (
            <Loader2Icon className="animate-spin" />
          ) : null}
          {t("composerTags.loadMore")}
        </Button>
      ) : null}

      <p className="text-muted-foreground text-xs">
        {t("posts.export.dialog.tagsHint")}{" "}
        {t("posts.export.dialog.tagsMax", { max: MAX_EXPORT_TAG_FILTERS })}
      </p>
    </div>
  )
}
