"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import type { PlanLine } from "../lib/plan-lines"
import { AiConnectLink } from "./ai-connect-link"
import { NeedsInputNote } from "./needs-input-note"

/** What a line says about what the post is made of and where its idea came from. */
const useLineLabels = () => {
  const t = useTranslations("socialPostsAi")
  const formats: Record<PlanLine["format"], string> = {
    carousel: t("plan.format.carousel"),
    image: t("plan.format.image"),
    video: t("plan.format.video"),
  }
  const sources: Record<PlanLine["idea"]["source"], string> = {
    comment: t("guided.source.comment"),
    occasion: t("guided.source.occasion"),
    pageFit: t("guided.source.pageFit"),
    pastPost: t("guided.source.pastPost"),
    product: t("guided.source.product"),
  }
  // Why a line could not be written, for the causes a seller can act on; any
  // other (the AI or the post check refused what it says) is the general line.
  const failures: Record<string, string> = {
    aiDailyLimitReached: t("plan.reason.dailyLimit"),
    aiNotConnected: t("plan.reason.notConnected"),
    aiRateLimited: t("plan.reason.busy"),
    aiRequestInProgress: t("plan.reason.busy"),
    draftFailed: t("plan.reason.retry"),
    integrationUnavailable: t("plan.reason.connection"),
    rateLimited: t("plan.reason.busy"),
    timeout: t("plan.reason.slow"),
    workerLost: t("plan.reason.stopped"),
  }
  const failure = (code: string | null): string =>
    (code ? failures[code] : undefined) ?? t("plan.failed")
  return { failure, formats, sources }
}

const dateOf = (dateKey: string): Date => new Date(`${dateKey}T00:00:00Z`)

/** One line of the plan: the day, what the post is made of and where the idea came from, its title, and what can be done with it. */
export const PlanLineCard = ({
  busy,
  line,
  onChange,
  onRestore,
  readOnly,
  workspaceId,
}: {
  /** An action on this line is running. */
  busy: boolean
  line: PlanLine
  onChange: () => void
  onRestore: () => void
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi")
  const format = useFormatter()
  const labels = useLineLabels()
  const skipped = line.status === "skipped"
  const editable = line.status === "planned" || line.status === "failed"
  const day = dateOf(line.date)
  return (
    <li
      className={cn(
        "flex items-center gap-3 rounded-xl bg-primary/10 px-3.5 py-2.5",
        skipped && "bg-muted opacity-70",
      )}
    >
      <div className="w-9 shrink-0 text-center">
        <div className="font-semibold text-[11px] text-primary">
          {format.dateTime(day, { timeZone: "UTC", weekday: "short" })}
        </div>
        <b className="text-[17px]">
          {format.dateTime(day, { day: "2-digit", timeZone: "UTC" })}
        </b>
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="font-semibold text-[11px] text-primary">
          {t("plan.label", {
            format: labels.formats[line.format],
            source: labels.sources[line.idea.source],
          })}
        </div>
        <div
          className={cn(
            "font-semibold text-sm leading-snug",
            skipped && "line-through",
          )}
        >
          {line.idea.title}
        </div>
        {line.idea.needsInput && !skipped ? (
          <NeedsInputNote>{line.idea.needsInput}</NeedsInputNote>
        ) : null}
        {line.status === "drafting" ? (
          <span className="flex items-center gap-1 text-muted-foreground text-xs">
            <Loader2Icon aria-hidden className="size-3 animate-spin" />
            {t("plan.writing")}
          </span>
        ) : null}
        {line.status === "failed" ? (
          <span
            className="flex flex-wrap items-center gap-2 text-destructive text-xs"
            role="alert"
          >
            {labels.failure(line.errorCode)}
            <AiConnectLink
              code={line.errorCode ?? ""}
              workspaceId={workspaceId}
            />
          </span>
        ) : null}
      </div>
      {line.status === "drafted" && line.socialPostId ? (
        <Link
          className="flex min-h-8 pointer-coarse:min-h-11 shrink-0 items-center font-semibold text-primary text-sm hover:underline"
          href={`/space/${workspaceId}/posts/${line.socialPostId}/edit`}
        >
          {t("plan.openDraft")}
        </Link>
      ) : null}
      {editable ? (
        <Button
          className="min-h-8 pointer-coarse:min-h-11 shrink-0 font-semibold text-primary"
          disabled={readOnly || busy}
          onClick={onChange}
          type="button"
          variant="ghost"
        >
          {t("plan.change")}
        </Button>
      ) : null}
      {skipped ? (
        <Button
          className="min-h-8 pointer-coarse:min-h-11 shrink-0 font-semibold text-primary"
          disabled={readOnly || busy}
          onClick={onRestore}
          type="button"
          variant="ghost"
        >
          {t("plan.restore")}
        </Button>
      ) : null}
    </li>
  )
}
