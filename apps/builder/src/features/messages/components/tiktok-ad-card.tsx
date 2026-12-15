"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { MegaphoneIcon, PlayIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ConversationContactInboxResource } from "@/features/conversations/schema/resource"

type TiktokAdReferral = NonNullable<
  ConversationContactInboxResource["tiktokAdReferral"]
>

const TIKTOK_HOST_SUFFIX = ".tiktok.com"

/**
 * TikTok's player link, only when it is an https page on tiktok.com: the value
 * comes from a webhook, so anything else never becomes an iframe.
 */
export function tiktokPlayerUrl(sourceUrl: string | null): string | null {
  if (!sourceUrl) {
    return null
  }
  try {
    const url = new URL(sourceUrl)
    const onTiktok =
      url.hostname === "tiktok.com" || url.hostname.endsWith(TIKTOK_HOST_SUFFIX)
    return url.protocol === "https:" && onTiktok ? url.toString() : null
  } catch {
    return null
  }
}

/** The TikTok ad of the open conversation: the first inbox that came from one. */
export function selectConversationTiktokAd(
  contactInboxes:
    | readonly Pick<ConversationContactInboxResource, "tiktokAdReferral">[]
    | null
    | undefined,
): TiktokAdReferral | null {
  return (
    (contactInboxes ?? []).find((contactInbox) => contactInbox.tiktokAdReferral)
      ?.tiktokAdReferral ?? null
  )
}

/**
 * A strip above the messages: the customer came from this TikTok ad, with its
 * name, id and (when TikTok gave a player link) the ad video in a dialog. A
 * private video has no link, so only the name and id show.
 */
export function TiktokAdCard({ ad }: { ad: TiktokAdReferral }) {
  const t = useTranslations("messages.tiktokAd")
  const playerUrl = tiktokPlayerUrl(ad.sourceUrl)
  const name = ad.adTitle ?? ad.adId

  return (
    <div className="mt-2 flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
      <MegaphoneIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="truncate">
          {t("cameFrom")} <span className="font-medium">{name}</span>
        </p>
        {ad.adTitle ? (
          <p className="truncate font-mono text-muted-foreground text-xs">
            {t("adId", { adId: ad.adId })}
          </p>
        ) : null}
      </div>
      {playerUrl ? (
        <Dialog>
          <DialogTrigger
            render={
              <Button size="sm" type="button" variant="outline">
                <PlayIcon className="size-4" />
                {t("watchVideo")}
              </Button>
            }
          />
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle className="truncate">{name}</DialogTitle>
            </DialogHeader>
            <iframe
              allow="encrypted-media; fullscreen; picture-in-picture"
              className="aspect-9/16 w-full rounded-md border-0"
              referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
              src={playerUrl}
              title={name}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
