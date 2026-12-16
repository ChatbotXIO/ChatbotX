"use client"

import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import { useTranslations } from "next-intl"
import { Fragment } from "react"

const GAP = /(\[[^[\]]+\])/

/**
 * The post's words with every `[NAME]` gap as an amber button that asks for
 * the value in place. Which brackets are gaps is decided by `findPlaceholders`,
 * the same scan the server and the composer use.
 */
export const GapText = ({
  disabled = false,
  onFill,
  text,
}: {
  disabled?: boolean
  onFill: (name: string) => void
  text: string
}) => {
  const t = useTranslations()
  const gaps = new Set(findPlaceholders(text))
  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-normal">
      {text.split(GAP).map((part, index) => {
        const name = part.slice(1, -1).trim()
        // The split puts every bracketed part at an odd index.
        const key = `${index}-${part}`
        return index % 2 === 1 && gaps.has(name) ? (
          <button
            className="mx-0.5 min-h-8 pointer-coarse:min-h-11 cursor-pointer rounded-lg bg-amber-500/10 px-2 font-semibold text-amber-700 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:text-amber-400"
            disabled={disabled}
            key={key}
            onClick={() => onFill(name)}
            type="button"
          >
            {t("socialPostsAi.draft.missingChip", { name })}
          </button>
        ) : (
          <Fragment key={key}>{part}</Fragment>
        )
      })}
    </p>
  )
}
