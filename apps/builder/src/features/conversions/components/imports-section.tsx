"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { UploadIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { parseAsString, useQueryState } from "nuqs"
import { useState } from "react"
import {
  useActiveConversionImports,
  useConversionImports,
} from "../hooks/use-sources"
import { disabledReasonFor } from "../lib/access"
import { describeDestinationRef } from "../lib/destination-label"
import { importOutcome } from "../lib/import-progress"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { ImportDetailDrawer } from "./import-detail-drawer"
import { ImportStatusBadge } from "./import-status"
import { ImportStopButton } from "./import-stop-button"
import { ImportWizardDialog } from "./import-wizard-dialog"
import { SectionError } from "./section-error"

/** The outcome counts of a row of the list: a preview only says what would happen. */
const outcomeKeys = (dryRun: boolean) =>
  dryRun
    ? ([
        { key: "conversions.imports.outcome.wouldSend", count: "sent" },
        { key: "conversions.imports.outcome.wouldSkip", count: "skipped" },
        { key: "conversions.imports.outcome.wouldFail", count: "failed" },
      ] as const)
    : ([
        { key: "conversions.imports.outcome.sent", count: "sent" },
        { key: "conversions.imports.outcome.skipped", count: "skipped" },
        { key: "conversions.imports.outcome.failed", count: "failed" },
      ] as const)

const SKELETON_ROWS = ["a", "b", "c"]

/** Who started an import: the member, or "API" for a token; nothing when it is unknown (a member who is gone, or an import that predates the marker). */
function startedByLabel(
  t: ReturnType<typeof useTranslations>,
  startedBy: { kind: "member"; name: string } | { kind: "api" } | null,
): string | null {
  if (!startedBy) {
    return null
  }
  return startedBy.kind === "member"
    ? startedBy.name
    : t("conversions.source.api")
}

/** Imports: new import and the list of past ones with their progress and outcome. */
export function ImportsSection() {
  const t = useTranslations()
  const format = useFormatter()
  const access = useConversionsAccess()
  const importReason = disabledReasonFor(access, "import")
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useQueryState("import", parseAsString)
  const [creating, setCreating] = useState(false)
  const imports = useConversionImports(page)
  const active = useActiveConversionImports()
  const items = imports.data?.data ?? []

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold text-lg">
            {t("conversions.sources.imports")}
          </h2>
          <p className="max-w-prose text-muted-foreground text-sm">
            {t("conversions.imports.description")}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Button
            disabled={importReason !== null}
            onClick={() => setCreating(true)}
            type="button"
          >
            <UploadIcon aria-hidden="true" />
            {t("conversions.imports.new")}
          </Button>
          <DisabledReasonHint reason={importReason} />
        </div>
      </header>

      {imports.isPending ? (
        <div className="flex flex-col gap-2">
          {SKELETON_ROWS.map((key) => (
            <Skeleton className="h-20 w-full" key={key} />
          ))}
        </div>
      ) : null}
      {imports.isError ? (
        <SectionError
          onRetry={() => imports.refetch()}
          title={t("conversions.sources.imports")}
        />
      ) : null}
      {imports.isSuccess && items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <p className="font-medium">{t("conversions.imports.empty.title")}</p>
          <p className="max-w-prose text-muted-foreground text-sm">
            {t("conversions.imports.empty.description")}
          </p>
          <Button
            disabled={importReason !== null}
            onClick={() => setCreating(true)}
            type="button"
          >
            {t("conversions.imports.new")}
          </Button>
          <DisabledReasonHint reason={importReason} />
        </div>
      ) : null}

      {items.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {items.map((item) => {
            const outcome = importOutcome(item.countsByReason)
            return (
              <li
                className="flex flex-col gap-2 rounded-xl border bg-card p-4"
                key={item.id}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <button
                    className="min-w-0 text-start font-medium text-sm hover:underline focus-visible:underline"
                    onClick={() => setOpenId(item.id)}
                    type="button"
                  >
                    <span className="block truncate">{item.fileName}</span>
                  </button>
                  <ImportStatusBadge
                    dryRun={item.dryRun}
                    status={item.status}
                  />
                </div>
                <p className="text-muted-foreground text-xs">
                  {[
                    item.destination
                      ? describeDestinationRef(t, item.destination)
                      : t("conversions.events.destinationRemoved"),
                    startedByLabel(t, item.startedBy),
                    format.dateTime(item.createdAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <p className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
                  <span>
                    {t("conversions.imports.progress", {
                      processed: format.number(item.processedCount),
                      total: format.number(item.totalCount),
                    })}
                  </span>
                  {outcomeKeys(item.dryRun).map(({ key, count }) => (
                    <span key={key}>{t(key, { count: outcome[count] })}</span>
                  ))}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => setOpenId(item.id)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("conversions.imports.details")}
                  </Button>
                  <ImportStopButton
                    cancelRequested={item.cancelRequested}
                    dryRun={item.dryRun}
                    importId={item.id}
                    status={item.status}
                  />
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}

      {imports.data && imports.data.pageCount > 1 ? (
        <div className="flex items-center justify-center gap-2">
          <Button
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("actions.back")}
          </Button>
          <span className="text-muted-foreground text-xs">
            {t("conversions.imports.page", {
              page,
              total: imports.data.pageCount,
            })}
          </span>
          <Button
            disabled={page >= imports.data.pageCount}
            onClick={() => setPage(page + 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("actions.next")}
          </Button>
        </div>
      ) : null}

      {creating ? (
        <ImportWizardDialog
          imports={active.imports}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {openId ? (
        <ImportDetailDrawer importId={openId} onClose={() => setOpenId(null)} />
      ) : null}
    </section>
  )
}
