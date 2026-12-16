"use client"

import type { SocialPostFeedAiTextMode } from "@chatbotx.io/database/partials"
import { socialPostFeedAiTextModes } from "@chatbotx.io/database/partials"
import { useTranslations } from "next-intl"
import { useId } from "react"

/**
 * With AI writing on: one text for every network, or one per network (one AI
 * call per network for each post, so the cost is said next to the choice).
 */
export const FeedAiTextModeField = ({
  onChange,
  value,
}: {
  onChange: (mode: SocialPostFeedAiTextMode) => void
  value: SocialPostFeedAiTextMode
}) => {
  const t = useTranslations("posts.feeds.form.aiTextMode")
  const name = useId()

  return (
    <fieldset className="space-y-1">
      <legend className="font-medium text-sm">{t("label")}</legend>
      {socialPostFeedAiTextModes.options.map((mode) => (
        <label className="flex items-start gap-2 text-sm" key={mode}>
          <input
            checked={value === mode}
            className="mt-1"
            name={name}
            onChange={() => onChange(mode)}
            type="radio"
          />
          <span>
            {t(mode)}
            {mode === "perNetwork" ? (
              <span className="block text-muted-foreground text-xs">
                {t("perNetworkCost")}
              </span>
            ) : null}
          </span>
        </label>
      ))}
    </fieldset>
  )
}
