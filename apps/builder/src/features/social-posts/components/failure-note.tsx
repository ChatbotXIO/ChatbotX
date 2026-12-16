"use client"

import { useTranslations } from "next-intl"
import { failureText } from "../lib/quota-message"

/** Why a destination or part is not out, with the network's own words below in small print. */
export const FailureNote = ({
  failure,
}: {
  failure: Parameters<typeof failureText>[0]
}) => {
  const t = useTranslations()
  const reason = failureText(failure, t)
  return reason ? (
    <div className="w-full space-y-0.5">
      <p className="text-destructive">{reason.text}</p>
      {reason.detail ? (
        <p className="break-words text-muted-foreground text-xs">
          {reason.detail}
        </p>
      ) : null}
    </div>
  ) : null
}
