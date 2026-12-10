"use client"

import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import type { z } from "zod"
import type { aiSeriesResource } from "@/features/social-posts/schema"
import { AiSeriesForm } from "./ai-series-form"
import { AiSeriesList } from "./ai-series-list"

/**
 * The page of the recurring AI posts (screen 21): the form that turns a
 * schedule on, and below it the schedules that exist, each with pause, resume,
 * edit and end. Edit fills the same form with that schedule.
 */
export const AiSeriesView = ({
  readOnly,
  timezone,
  workspaceId,
}: {
  readOnly: boolean
  timezone: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const [editing, setEditing] = useState<z.infer<
    typeof aiSeriesResource
  > | null>(null)
  const formTop = useRef<HTMLDivElement>(null)
  return (
    <div className="flex min-h-full w-full flex-col">
      <header className="space-y-1">
        <h1 className="font-bold text-2xl tracking-tight">
          {t("socialPostsAi.series.title")}
        </h1>
        <p className="text-[13px] text-muted-foreground">
          {t("socialPostsAi.series.intro")}
        </p>
      </header>
      <div className="flex-1 space-y-6 pt-3" ref={formTop}>
        <AiSeriesForm
          editing={editing}
          // A new key gives the form a fresh state for each series (or the empty one).
          key={editing?.id ?? "new"}
          onEditDone={() => setEditing(null)}
          readOnly={readOnly}
          timezone={editing?.timezone ?? timezone}
          workspaceId={workspaceId}
        />
        <AiSeriesList
          onEdit={(series) => {
            setEditing(series)
            formTop.current?.scrollIntoView?.({ block: "start" })
          }}
          readOnly={readOnly}
          workspaceId={workspaceId}
        />
      </div>
    </div>
  )
}
