"use client"

import type { ConversionSource } from "@chatbotx.io/database/partials"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useWorkspaceId } from "@/hooks/routing"
import { useConversionsOverview } from "../hooks/use-conversions"
import { conversionsEventsPath } from "../lib/event-filters"
import { sourceLabelKey } from "../lib/labels"
import { SectionError } from "./section-error"

const SOURCES = [
  "manual",
  "flow",
  "trigger",
] as const satisfies readonly ConversionSource[]

const guideKey = {
  manual: "conversions.otherSources.manual",
  flow: "conversions.otherSources.flow",
  trigger: "conversions.otherSources.trigger",
} as const satisfies Record<(typeof SOURCES)[number], string>

const OVERVIEW_DAYS = 30

/** The other ways an event reaches Meta, with how many each sent lately and a line on how to use it. */
export function OtherSourcesSection() {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const overview = useConversionsOverview({ rangeDays: OVERVIEW_DAYS })
  // The overview answers with what it could read: a part that failed leaves its
  // figures short, so a count from it is unknown, never an authoritative zero.
  const isUnknown =
    overview.isError ||
    (overview.data?.sources.some(
      ({ part, status }) => part !== "destinations" && status === "error",
    ) ??
      false)

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="font-semibold text-lg">
          {t("conversions.sources.other")}
        </h2>
        <p className="max-w-prose text-muted-foreground text-sm">
          {t("conversions.otherSources.description")}
        </p>
      </header>
      {isUnknown ? (
        <SectionError
          onRetry={() => overview.refetch()}
          title={t("conversions.sources.other")}
        />
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {SOURCES.map((source) => {
          const sent = overview.data?.bySource.find(
            (row) => row.source === source,
          )?.counts.sent
          return (
            <article
              className="flex flex-col gap-2 rounded-xl border bg-card p-4"
              key={source}
            >
              <h3 className="font-medium text-sm">
                {t(sourceLabelKey[source])}
              </h3>
              {overview.isPending ? <Skeleton className="h-5 w-24" /> : null}
              {/* A failed or partial read shows no figure: a zero would say nothing was sent. */}
              {isUnknown ? (
                <p className="font-semibold text-muted-foreground text-xl">—</p>
              ) : null}
              {overview.isSuccess && !isUnknown ? (
                <p className="font-semibold text-xl tabular-nums">
                  {format.number(sent ?? 0)}
                  <span className="ms-2 font-normal text-muted-foreground text-xs">
                    {t("conversions.otherSources.sentLately", {
                      days: OVERVIEW_DAYS,
                    })}
                  </span>
                </p>
              ) : null}
              <p className="text-muted-foreground text-sm">
                {t(guideKey[source])}
              </p>
              <Link
                className="w-fit text-primary text-sm underline"
                href={conversionsEventsPath(workspaceId, { source })}
              >
                {t("conversions.events.viewAll")}
              </Link>
            </article>
          )
        })}
      </div>
    </section>
  )
}
