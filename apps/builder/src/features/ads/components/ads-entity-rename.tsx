"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { CheckIcon, Loader2Icon, PencilIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useRef, useState } from "react"
import { toast } from "sonner"
import {
  entityTargetOf,
  useAdsEntityChange,
} from "../hooks/use-ads-entity-change"
import { currencyDecimals } from "../lib/ads-entity-change"
import { useEntityResultText } from "./ads-entity-result"

/**
 * The pencil beside a name and, once pressed, the input that renames the
 * object at the network: Enter saves, Escape cancels, focus goes back to the
 * pencil. An answer that is not "saved" stays under the input in words.
 */
export function AdsEntityRename({
  children,
  row,
  workspaceId,
}: {
  /** The name as it is shown while not editing. */
  children: React.ReactNode
  row: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const change = useAdsEntityChange()
  const resultText = useEntityResultText()
  const pencil = useRef<HTMLButtonElement>(null)
  const messageId = useId()
  const name = row.name ?? row.key
  const [isEditing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  const [message, setMessage] = useState<string | null>(null)

  const close = () => {
    setEditing(false)
    setMessage(null)
    // The input is gone next frame: the pencil takes the focus back.
    requestAnimationFrame(() => pencil.current?.focus())
  }

  const save = async () => {
    const next = draft.trim()
    if (next === "") {
      setMessage(t("ads.entityChange.rename.empty"))
      return
    }
    if (next === name) {
      close()
      return
    }
    try {
      const { result } = await change.update({
        ...entityTargetOf(workspaceId, row),
        change: { kind: "rename", name: next },
      })
      const text = resultText(result, {
        currency: null,
        decimals: currencyDecimals(null),
        minimumBudget: null,
      })
      if (result.outcome === "updated" || result.outcome === "accepted") {
        toast.success(text)
        close()
      } else if (result.outcome === "unchanged") {
        toast.info(text)
        close()
      } else if (result.outcome === "unverified") {
        // The list reads the name again: say so, and stop editing.
        toast.info(text)
        close()
      } else {
        setMessage(text)
      }
    } catch {
      setMessage(t("ads.entityChange.failed"))
    }
  }

  if (!isEditing) {
    return (
      <span className="flex min-w-0 items-center gap-1">
        {children}
        <Button
          aria-label={t("ads.entityChange.rename.aria", { name })}
          className="size-6 shrink-0"
          onClick={() => {
            setDraft(name)
            setEditing(true)
          }}
          ref={pencil}
          size="icon"
          type="button"
          variant="ghost"
        >
          <PencilIcon aria-hidden="true" className="size-3.5" />
        </Button>
      </span>
    )
  }
  return (
    <form
      className="flex min-w-0 flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <span className="flex min-w-0 items-center gap-1">
        <Input
          aria-describedby={message ? messageId : undefined}
          aria-invalid={message ? true : undefined}
          aria-label={t("ads.entityChange.rename.label", { name })}
          autoFocus
          className="h-8 min-w-0"
          disabled={change.isUpdating}
          maxLength={400}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault()
              event.stopPropagation()
              close()
            }
          }}
          value={draft}
        />
        <Button
          aria-label={t("ads.entityChange.rename.save")}
          className="size-8 shrink-0"
          disabled={change.isUpdating}
          size="icon"
          type="submit"
          variant="default"
        >
          {change.isUpdating ? (
            <Loader2Icon aria-hidden="true" className="animate-spin" />
          ) : (
            <CheckIcon aria-hidden="true" />
          )}
        </Button>
        <Button
          aria-label={t("ads.entityChange.rename.cancel")}
          className="size-8 shrink-0"
          disabled={change.isUpdating}
          onClick={close}
          size="icon"
          type="button"
          variant="outline"
        >
          <XIcon aria-hidden="true" />
        </Button>
      </span>
      {message ? (
        <span className="text-destructive text-xs" id={messageId} role="alert">
          {message}
        </span>
      ) : null}
    </form>
  )
}
