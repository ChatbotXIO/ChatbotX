"use client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { GlobeIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  PROVIDER_ICON_CONFIG,
  ProviderAvatar,
} from "@/features/social-accounts/components/provider-avatar"
import {
  type ComposerMedia,
  type ComposerPreviewItem,
  type ComposerTarget,
  PROVIDER_LABELS,
} from "../lib/composer-state"
import {
  linkDomain,
  type PreviewPage,
  previewMediaLayout,
  previewPages,
} from "../lib/preview-media-layout"
import { PreviewMedia } from "./post-preview-media"
import type { TargetDestination } from "./target-card"

const FRAME_BY_PROVIDER = {
  facebook: "rounded-lg",
  instagram: "rounded-2xl",
  threads: "rounded-2xl",
  tiktok: "rounded-2xl",
} as const satisfies Record<ComposerPreviewItem["provider"], string>

const PageNetworkIcon = ({
  provider,
}: {
  provider: PreviewPage["provider"]
}) => {
  const { Icon, className, fill } = PROVIDER_ICON_CONFIG[provider]
  return (
    <Icon
      aria-hidden="true"
      className={cn("size-3 shrink-0", className)}
      {...(fill !== undefined && !className && { fill })}
    />
  )
}

/** A destination as the preview picker lists it: its picture, its name and the network mark. */
const PreviewPageLabel = ({ page }: { page: PreviewPage }) => (
  <span className="flex min-w-0 items-center gap-2">
    <ProviderAvatar
      avatar={page.avatar}
      className="size-5"
      provider={page.provider}
    />
    <span className="truncate">{page.label}</span>
    <PageNetworkIcon provider={page.provider} />
  </span>
)

/**
 * Which destination the preview shows, as a dropdown: one line however many
 * pages are chosen. Hidden for a single destination (the card names it).
 */
export const PreviewPagePicker = ({
  ariaLabel,
  onChoose,
  selectedId,
  pages,
}: {
  /** The trigger's name; the preview's "Page to preview" when absent. */
  ariaLabel?: string
  onChoose: (destinationId: string) => void
  selectedId: string
  pages: PreviewPage[]
}) => {
  const t = useTranslations()
  const selected = pages.find((page) => page.destinationId === selectedId)
  if (pages.length < 2 || !selected) {
    return null
  }
  return (
    <Select
      onValueChange={(value) => {
        if (typeof value === "string") {
          onChoose(value)
        }
      }}
      value={selectedId}
    >
      <SelectTrigger
        aria-label={ariaLabel ?? t("composer.previewPage")}
        className="w-full"
      >
        <SelectValue>
          <PreviewPageLabel page={selected} />
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {pages.map((page) => (
          <SelectItem
            aria-label={`${PROVIDER_LABELS[page.provider]}: ${page.label}`}
            key={page.destinationId}
            // Typing a name jumps to it; the avatar's text is not part of it.
            label={page.label}
            value={page.destinationId}
          >
            <PreviewPageLabel page={page} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The Facebook link card: the host above the full address. */
const LinkCard = ({ url }: { url: string }) => (
  <div className="flex items-center gap-2 rounded-md border bg-muted/50 px-3 py-2">
    <GlobeIcon
      aria-hidden="true"
      className="size-4 shrink-0 text-muted-foreground"
    />
    <div className="min-w-0">
      <p className="truncate font-medium text-sm">{linkDomain(url) ?? url}</p>
      <p className="truncate text-muted-foreground text-xs">{url}</p>
    </div>
  </div>
)

/** The post as one destination would show it, from the server's normalised content. */
export const PostPreview = ({
  destinations,
  isLoading,
  items,
  media,
  targets,
}: {
  destinations: ReadonlyMap<string, TargetDestination>
  isLoading: boolean
  items: ComposerPreviewItem[]
  /** The shared files, shown when a destination has no files of its own. */
  media: ComposerMedia[]
  /** The selected destinations, for the files a customised one carries. */
  targets: readonly ComposerTarget[]
}) => {
  const t = useTranslations()
  const [chosenId, setChosenId] = useState<string | null>(null)
  const item =
    items.find((candidate) => candidate.destinationId === chosenId) ?? items[0]
  const destination = item ? destinations.get(item.destinationId) : undefined

  if (!(item && destination)) {
    return (
      <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground text-sm">
        {t("composer.previewEmpty")}
      </p>
    )
  }
  const pages = previewPages(
    items,
    destinations,
    (provider) => PROVIDER_LABELS[provider],
  )
  const target = targets.find(
    (candidate) => candidate.destinationId === item.destinationId,
  )
  const own = target?.media
  const followUps = [
    ...(target?.parts ?? []),
    target?.firstComment ?? "",
  ].flatMap((followUp) => followUp.trim() || [])
  const files = (own ?? media).slice(
    0,
    Math.max(item.mediaCount, 0) || undefined,
  )
  const layout = previewMediaLayout(
    item.provider,
    item.contentType,
    files.length,
  )
  const text = (
    <p className="whitespace-pre-wrap break-words text-sm">
      {item.text ?? (
        <span className="text-muted-foreground">{t("composer.noText")}</span>
      )}
    </p>
  )
  const isMediaFirst =
    item.provider === "instagram" || item.provider === "tiktok"
  const hasLinkCard =
    item.provider === "facebook" &&
    item.contentType === "link" &&
    item.linkUrl !== null

  return (
    <div className="space-y-3">
      <PreviewPagePicker
        onChoose={setChosenId}
        pages={pages}
        selectedId={item.destinationId}
      />
      <article
        aria-busy={isLoading}
        className={cn(
          "space-y-3 border bg-card p-3 transition-opacity",
          FRAME_BY_PROVIDER[item.provider],
          isLoading && "opacity-60",
        )}
      >
        <header className="flex items-center gap-2">
          <ProviderAvatar
            avatar={destination.avatar}
            className="size-8"
            provider={destination.provider}
          />
          <div className="min-w-0">
            <p className="truncate font-semibold text-sm">{destination.name}</p>
            <p className="text-muted-foreground text-xs">
              {t("composer.justNow")}
            </p>
          </div>
        </header>
        {isMediaFirst ? null : text}
        <PreviewMedia
          isSquare={item.provider === "instagram"}
          layout={layout}
          media={files}
        />
        {isMediaFirst ? text : null}
        {hasLinkCard && item.linkUrl ? <LinkCard url={item.linkUrl} /> : null}
        {item.linkUrl && !hasLinkCard ? (
          <p className="truncate text-primary text-xs">{item.linkUrl}</p>
        ) : null}
      </article>
      {followUps.length > 0 ? (
        <ol className="ml-4 space-y-2 border-l pl-3">
          {followUps.map((followUp, index) => (
            <li
              className="whitespace-pre-wrap break-words rounded-lg border bg-card p-3 text-sm"
              // Published in this order; two of them may say the same.
              key={`${index.toString()}-${followUp}`}
            >
              {followUp}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}
