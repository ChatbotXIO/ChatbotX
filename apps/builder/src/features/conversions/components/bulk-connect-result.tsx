"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useRouter, useSearchParams } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import {
  type CapiBatchResult,
  readCapiBatchResult,
} from "@/features/meta-conversions/lib/capi-connect-result"
import { useWorkspaceId } from "@/hooks/routing"
import { useApplyRules } from "../hooks/use-apply-rules"
import {
  useBulkRuleSuggestions,
  useInvalidateConversions,
} from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { forgetBulkTargets, readBulkTargets } from "../lib/bulk-targets"
import { batchRejectionLabelKey } from "../lib/rule-errors"
import { describeRule } from "../lib/rule-sentence"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"

const BATCH_PARAMS = ["capiConnect", "connected", "failed"] as const

/**
 * "Apply the N rules your other destinations use to the M destinations just
 * connected". The rules are previewed first and nothing is created until the
 * explicit click; one batch create per rule skips destinations that already
 * have an equivalent one. A destination the server rejects (one that did not
 * connect, or any other refusal) is reported with a retry for just those.
 */
function ApplyRules({
  targets,
  connected,
}: {
  targets: string[]
  connected: number
}) {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateConversions()
  const disabledReason = disabledReasonFor(access, "write")
  const [isPreviewing, setIsPreviewing] = useState(false)
  const [isDone, setIsDone] = useState(false)
  // The destinations that did not take every rule: a retry goes only to them.
  const [failedTargets, setFailedTargets] = useState<string[]>([])
  const { rules } = useBulkRuleSuggestions(targets)
  const { applyRules, isPending } = useApplyRules()
  if (isDone || rules.length === 0) {
    return null
  }

  const applyAll = async () => {
    const destinations = failedTargets.length > 0 ? failedTargets : targets
    const result = await applyRules(rules, destinations)
    invalidate()
    setFailedTargets(result.failedTargets)
    if (result.rejectionCodes.length > 0) {
      toast.error(t(batchRejectionLabelKey(result.rejectionCodes[0])))
    }
    if (result.failedTargets.length === 0) {
      setIsDone(true)
      forgetBulkTargets(workspaceId)
      toast.success(
        t("conversions.bulk.result.applied", { count: result.created }),
      )
    }
  }

  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <p className="text-sm">
        {t("conversions.bulk.result.applyPrompt", {
          rules: rules.length,
          destinations: connected,
        })}
      </p>
      {isPreviewing ? (
        <>
          <ul className="flex flex-col gap-1.5">
            {rules.map((rule) => (
              <li
                className="rounded-lg border border-dashed px-3 py-2 text-sm"
                key={`${rule.eventType}-${JSON.stringify(rule.trigger)}-${rule.valueSource}-${rule.value}`}
              >
                {describeRule(t, format, rule)}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">
            {t("conversions.bulk.result.applyNote")}
          </p>
          {failedTargets.length > 0 ? (
            <p className="text-destructive text-sm" role="alert">
              {t("conversions.bulk.result.applyFailed", {
                count: failedTargets.length,
              })}
            </p>
          ) : null}
          <div>
            <Button
              disabled={disabledReason !== null || isPending}
              onClick={applyAll}
              size="sm"
              type="button"
            >
              {isPending ? <Loader2Icon className="animate-spin" /> : null}
              {failedTargets.length > 0
                ? t("actions.retry")
                : t("conversions.bulk.result.apply", { count: connected })}
            </Button>
            <DisabledReasonHint reason={disabledReason} />
          </div>
        </>
      ) : (
        <div>
          <Button
            onClick={() => setIsPreviewing(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("conversions.bulk.result.preview")}
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * What a bulk connect left behind: "7 connected · 2 need attention". The counts
 * come from the redirect; which destinations failed and why is already in the
 * list below, read from each destination's persisted setup state, so there is no
 * result store. Shown once, then the URL is cleaned so a refresh does not repeat it.
 */
export function BulkConnectResult({
  onShowFailed,
}: {
  onShowFailed: () => void
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const searchParams = useSearchParams()
  const router = useRouter()
  const invalidate = useInvalidateConversions()
  const [result, setResult] = useState<CapiBatchResult | null>(null)
  const [targets, setTargets] = useState<string[]>([])

  useEffect(() => {
    const read = readCapiBatchResult(searchParams)
    if (!read) {
      return
    }
    setResult(read)
    setTargets(readBulkTargets(workspaceId))
    invalidate()
    const params = new URLSearchParams(searchParams.toString())
    for (const name of BATCH_PARAMS) {
      params.delete(name)
    }
    const query = params.size > 0 ? `?${params.toString()}` : ""
    router.replace(`${window.location.pathname}${query}`, { scroll: false })
  }, [searchParams, workspaceId, router, invalidate])

  if (!result) {
    return null
  }
  return (
    <section
      aria-label={t("conversions.bulk.result.title")}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <p className="font-semibold" role="status">
        {result.failed === 0
          ? t("conversions.bulk.result.allConnected", {
              count: result.connected,
            })
          : t("conversions.bulk.result.summary", {
              connected: result.connected,
              failed: result.failed,
            })}
      </p>
      {result.failed > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-muted-foreground text-sm">
            {t("conversions.bulk.result.failedHelp")}
          </p>
          <Button
            onClick={onShowFailed}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("conversions.bulk.result.showFailed")}
          </Button>
        </div>
      ) : null}
      {result.connected > 0 ? (
        <ApplyRules connected={result.connected} targets={targets} />
      ) : null}
      <div>
        <Button
          onClick={() => {
            forgetBulkTargets(workspaceId)
            setResult(null)
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("conversions.bulk.result.dismiss")}
        </Button>
      </div>
    </section>
  )
}
