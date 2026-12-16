"use client"

import type { PageProfileSourceName } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { useUpdatePageProfile } from "../hooks/use-page-profile"
import { usePostsAiErrorMessage } from "../hooks/use-posts-ai-error-message"
import { PAGE_PROFILE_FIELD_MAX_CHARS } from "../page-profile-schema"

type FieldCardProps = {
  destinationId: string
  /** `null` for the card that cannot be edited by hand (what customers ask). */
  editableAs: "sells" | "voice" | "contact" | null
  editedByUser?: boolean
  readOnly: boolean
  sources: readonly PageProfileSourceName[]
  title: string
  value: string
  workspaceId: string
}

/** The sources the profile builder names; anything else is not shown. */
const useSourceLine = () => {
  const t = useTranslations()
  const format = useFormatter()
  const labels: Record<PageProfileSourceName, string> = {
    comments: t("socialPostsAi.pageProfile.sources.comments"),
    facts: t("socialPostsAi.pageProfile.sources.facts"),
    posts: t("socialPostsAi.pageProfile.sources.posts"),
    products: t("socialPostsAi.pageProfile.sources.products"),
  }
  return (
    sources: readonly PageProfileSourceName[],
    editedByUser: boolean,
  ): string | null => {
    if (editedByUser) {
      return t("socialPostsAi.pageProfile.editedByYou")
    }
    const names = sources.map((source) => labels[source])
    return names.length > 0
      ? t("socialPostsAi.pageProfile.sourceLine", {
          sources: format.list(names, { type: "conjunction" }),
        })
      : null
  }
}

const EditForm = ({
  initial,
  onClose,
  onSave,
  pending,
  failed,
  label,
}: {
  failed: string | null
  initial: string
  label: string
  onClose: () => void
  onSave: (value: string) => void
  pending: boolean
}) => {
  const t = useTranslations()
  const [draft, setDraft] = useState(initial)
  const value = draft.trim()
  return (
    <div className="space-y-2">
      <Textarea
        aria-label={label}
        autoFocus
        className="min-h-20 rounded-xl bg-card text-sm leading-normal"
        disabled={pending}
        maxLength={PAGE_PROFILE_FIELD_MAX_CHARS}
        onChange={(event) => setDraft(event.target.value)}
        value={draft}
      />
      {failed ? (
        <p className="text-destructive text-xs" role="alert">
          {failed}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button
          className="pointer-coarse:min-h-11"
          disabled={pending}
          onClick={onClose}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("actions.cancel")}
        </Button>
        <Button
          className="pointer-coarse:min-h-11"
          disabled={pending || value.trim() === initial.trim()}
          onClick={() => onSave(value)}
          size="sm"
          type="button"
        >
          {t("actions.save")}
        </Button>
      </div>
    </div>
  )
}

/** One thing the AI understands about the page, with where it read it and, for three of them, "Edit". */
export const PageProfileFieldCard = ({
  destinationId,
  editableAs,
  editedByUser = false,
  readOnly,
  sources,
  title,
  value,
  workspaceId,
}: FieldCardProps) => {
  const t = useTranslations()
  const errorMessage = usePostsAiErrorMessage()
  const sourceLine = useSourceLine()
  const update = useUpdatePageProfile()
  const [editing, setEditing] = useState(false)
  const source = sourceLine(sources, editedByUser)

  const save = (next: string) => {
    if (!editableAs) {
      return
    }
    update.mutate(
      { destinationId, fields: { [editableAs]: next }, workspaceId },
      { onSuccess: () => setEditing(false) },
    )
  }

  return (
    <section className="space-y-1 rounded-xl border bg-card px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
          {title}
        </h2>
        {editableAs && !editing ? (
          <Button
            aria-label={t("socialPostsAi.pageProfile.editField", {
              field: title,
            })}
            className="h-auto min-h-8 pointer-coarse:min-h-11 p-0 font-semibold text-[13px]"
            disabled={readOnly}
            onClick={() => {
              update.reset()
              setEditing(true)
            }}
            type="button"
            variant="link"
          >
            {t("socialPostsAi.pageProfile.edit")}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <EditForm
          failed={
            update.isError ? errorMessage(errorCodeOf(update.error)) : null
          }
          initial={value}
          label={title}
          onClose={() => setEditing(false)}
          onSave={save}
          pending={update.isPending}
        />
      ) : (
        <>
          <p className="text-sm leading-normal">
            {value || (
              <span className="text-muted-foreground">
                {t("socialPostsAi.pageProfile.empty")}
              </span>
            )}
          </p>
          {source ? (
            <p className="text-muted-foreground text-xs">{source}</p>
          ) : null}
        </>
      )}
    </section>
  )
}
