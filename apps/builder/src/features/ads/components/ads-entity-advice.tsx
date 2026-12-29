"use client"

import type { EntityRecommendation } from "@chatbotx.io/business/ads-entity-management/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { ExternalLinkIcon, LightbulbIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { adviceTypeLabel } from "../lib/advice-type-label"

/**
 * "Cần cải thiện": the network's own advice for the row, only when it sent
 * some (never our opinion). Each item opens the network's page; nothing is
 * applied from here. A member who manages ads can hide an item (our own hide:
 * nothing is sent to the network) and show it again from the list of hidden
 * ones; advice without a `type` has no stable name and cannot be hidden.
 */
export function AdsEntityAdvice({
  advice,
  hidden = [],
  name,
  onHide,
  onRestore,
}: {
  advice: readonly EntityRecommendation[]
  /** The items the workspace hid for this row. */
  hidden?: readonly EntityRecommendation[]
  /** The row's name, for the button's accessible label. */
  name: string
  onHide?: (adviceKey: string) => void
  onRestore?: (adviceKey: string) => void
}) {
  const t = useTranslations()
  if (advice.length === 0 && hidden.length === 0) {
    return null
  }
  return (
    <Popover>
      <PopoverTrigger
        aria-label={
          advice.length === 0
            ? t("ads.entity.advice.openHidden", { name, count: hidden.length })
            : t("ads.entity.advice.open", { name, count: advice.length })
        }
        className="inline-flex items-center gap-1 rounded-sm text-amber-700 text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring dark:text-amber-400"
      >
        <LightbulbIcon aria-hidden className="size-3.5" />
        {advice.length === 0
          ? t("ads.entity.advice.labelHidden", { count: hidden.length })
          : t("ads.entity.advice.label", { count: advice.length })}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <p className="mb-2 font-medium text-sm">
          {t("ads.entity.advice.title")}
        </p>
        <ul className="flex flex-col gap-3">
          {advice.map((item, index) => {
            const typeLabel = adviceTypeLabel(item.type)
            return (
              <li
                className="flex flex-col gap-1 text-sm"
                // The networks send no id for an item: its position is its identity here.
                // biome-ignore lint/suspicious/noArrayIndexKey: the list is read only
                key={index}
              >
                {/* The network's type code, humanized: Google and TikTok send a code, no sentence. */}
                {typeLabel ? (
                  <span className="font-medium">{typeLabel}</span>
                ) : null}
                {item.body ? <span>{item.body}</span> : null}
                {item.body || typeLabel ? null : (
                  <span className="text-muted-foreground">
                    {t("ads.entity.advice.noText")}
                  </span>
                )}
                {item.liftEstimate ? (
                  <span className="text-muted-foreground text-xs">
                    {item.liftEstimate}
                  </span>
                ) : null}
                {item.url ? (
                  <a
                    className="inline-flex items-center gap-1 text-primary text-xs hover:underline"
                    href={item.url}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {t("ads.entity.advice.openInNetwork")}
                    <ExternalLinkIcon aria-hidden className="size-3" />
                  </a>
                ) : null}
                {onHide && item.type ? (
                  <Button
                    className="h-auto self-start px-0 text-xs"
                    onClick={() => onHide(item.type ?? "")}
                    type="button"
                    variant="link"
                  >
                    {t("ads.entity.advice.hide")}
                  </Button>
                ) : null}
              </li>
            )
          })}
        </ul>
        {hidden.length > 0 ? (
          <div className="mt-3 flex flex-col gap-1 border-t pt-2">
            <p className="font-medium text-xs">
              {t("ads.entity.advice.hiddenTitle", { count: hidden.length })}
            </p>
            <ul className="flex flex-col gap-1">
              {hidden.map((item) => (
                <li
                  className="flex items-center justify-between gap-2 text-xs"
                  key={item.type ?? ""}
                >
                  <span>{adviceTypeLabel(item.type) ?? item.type}</span>
                  {onRestore && item.type ? (
                    <Button
                      className="h-auto px-0 text-xs"
                      onClick={() => onRestore(item.type ?? "")}
                      type="button"
                      variant="link"
                    >
                      {t("ads.entity.advice.restore")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="mt-3 text-muted-foreground text-xs">
          {t("ads.entity.advice.source")}
        </p>
      </PopoverContent>
    </Popover>
  )
}
