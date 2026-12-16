"use client"

import { useTranslations } from "next-intl"
import type { FactsChange } from "../lib/approve-failure"

/** What changed in the product a post names, in a sentence: it is gone, the price moved, or only the name did. */
export const FactsNote = ({ facts }: { facts: FactsChange }) => {
  const t = useTranslations("socialPostsAi.approval.facts")
  let text: string
  if (facts.available === 0) {
    text = t("gone", { name: facts.oldName })
  } else if (facts.oldPrice === facts.newPrice) {
    text = t("name", { newName: facts.newName, oldName: facts.oldName })
  } else {
    text = t("price", {
      name: facts.newName,
      newPrice: facts.newPrice,
      oldPrice: facts.oldPrice,
    })
  }
  return (
    <p
      className="rounded-lg bg-amber-500/10 px-3 py-2 font-semibold text-[13px] text-amber-700 leading-snug dark:text-amber-400"
      role="status"
    >
      {text}
    </p>
  )
}
