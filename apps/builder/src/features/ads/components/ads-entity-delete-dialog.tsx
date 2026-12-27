"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import type {
  DeleteEntityResult,
  PreviewDeleteOutput,
} from "@chatbotx.io/business/ads-entity-management/entity-structure-schema"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useId, useState } from "react"
import { entityTargetOf } from "../hooks/use-ads-entity-change"
import { useAdsEntityStructure } from "../hooks/use-ads-entity-structure"
import {
  idempotencyKeyOf,
  operationAnswered,
} from "../lib/ads-entity-structure-keys"
import { levelNounKey } from "../lib/ads-level-noun"
import { useEntityCodeText } from "./ads-entity-result"

const NO_DETAILS = {
  currency: null,
  decimals: 2,
  minimumBudget: null,
} as const

type Step =
  | { name: "loading" }
  | { name: "review"; preview: PreviewDeleteOutput }
  | { name: "done"; result: DeleteEntityResult }

/**
 * Delete a campaign, ad set or ad for good, in steps: the network is read now
 * (its name and what goes with it), the person types the name, Delete, then the
 * answer in words. A refusal shows its reason and nothing can be deleted.
 */
export function AdsEntityDeleteDialog({
  onOpenChange,
  row,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  row: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const structure = useAdsEntityStructure()
  const codeText = useEntityCodeText()
  const confirmId = useId()
  const [step, setStep] = useState<Step>({ name: "loading" })
  const [typed, setTyped] = useState("")
  const [message, setMessage] = useState<string | null>(null)
  const target = entityTargetOf(workspaceId, row)
  const name = row.name ?? row.key

  const { mutateAsync: previewDelete } = structure.previewDelete
  // The preview is read once when the dialog opens; its token works once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: one preview per dialog
  useEffect(() => {
    let isCurrent = true
    previewDelete(target)
      .then((preview) => {
        if (isCurrent) {
          setStep({ name: "review", preview })
        }
      })
      .catch(() => {
        if (isCurrent) {
          setMessage(t("ads.entityChange.failed"))
        }
      })
    return () => {
      isCurrent = false
    }
  }, [])

  const apply = async (preview: PreviewDeleteOutput) => {
    setMessage(null)
    // The key outlives this dialog until an answer comes: asking again after a lost answer replays the first call.
    const operation = `delete:${workspaceId}:${row.network}:${row.level}:${row.key}`
    try {
      const { result } = await structure.remove.mutateAsync({
        ...target,
        previewToken: preview.previewToken ?? undefined,
        idempotencyKey: idempotencyKeyOf(operation),
      })
      operationAnswered(operation)
      setStep({ name: "done", result })
    } catch {
      // No answer: the object may be gone.
      setMessage(t("ads.entityStructure.delete.noAnswer"))
    }
  }

  const doneText = (result: DeleteEntityResult): string => {
    switch (result.outcome) {
      case "deleted":
        return t("ads.entityStructure.delete.deleted")
      case "unverified":
        return t("ads.entityStructure.delete.unverified")
      case "rejected":
        return result.code
          ? codeText(result.code, {
              ...NO_DETAILS,
              seconds: result.retryAfterSeconds ?? null,
            })
          : t("ads.entityChange.code.providerRejected")
      default:
        return result.outcome satisfies never
    }
  }

  const insideText = (preview: PreviewDeleteOutput): string | null => {
    const counts = preview.childCounts
    if (!counts || (counts.adSets === 0 && counts.ads === 0)) {
      return null
    }
    const adNoun = t(levelNounKey("ad", row.network), { count: counts.ads })
    if (row.level === "campaign") {
      return t("ads.entityStructure.delete.insideCampaign", {
        adSets: counts.adSets,
        adSetNoun: t(levelNounKey("adSet", row.network), {
          count: counts.adSets,
        }),
        ads: counts.ads,
        adNoun,
      })
    }
    return t("ads.entityStructure.delete.insideAdSet", {
      ads: counts.ads,
      adNoun,
    })
  }

  const body = () => {
    if (step.name === "loading") {
      return message ? null : (
        <div aria-busy="true" className="flex flex-col gap-2" role="status">
          <span className="sr-only">
            {t("ads.entityStructure.delete.loading")}
          </span>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-9 w-full" />
        </div>
      )
    }
    if (step.name === "done") {
      return (
        <p className="text-sm" data-outcome={step.result.outcome} role="status">
          {doneText(step.result)}
        </p>
      )
    }
    const { preview } = step
    if (preview.refused) {
      return (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription role="alert">
            {codeText(preview.refused, {
              ...NO_DETAILS,
              seconds: preview.retryAfterSeconds ?? null,
            })}
          </AlertDescription>
        </Alert>
      )
    }
    const inside = insideText(preview)
    return (
      <div className="flex flex-col gap-3">
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertDescription>
            {t("ads.entityStructure.delete.warning")}
          </AlertDescription>
        </Alert>
        {row.level === "ad" ? null : (
          <div className="flex flex-col gap-1" data-testid="delete-inside">
            {/* Counts come from our last sync: what was added since, or not yet synced, goes too. */}
            <p className="text-sm">
              {t("ads.entityStructure.delete.insideAll")}
            </p>
            {inside ? (
              <p className="text-muted-foreground text-sm">{inside}</p>
            ) : null}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={confirmId}>
            {t("ads.entityStructure.delete.typeToConfirm", {
              name: preview.name ?? name,
            })}
          </Label>
          <Input
            autoComplete="off"
            id={confirmId}
            onChange={(event) => setTyped(event.target.value)}
            value={typed}
          />
        </div>
      </div>
    )
  }

  const footer = () => {
    if (step.name === "done") {
      return (
        <Button onClick={() => onOpenChange(false)} type="button">
          {t("ads.entityChange.dialog.close")}
        </Button>
      )
    }
    if (step.name === "loading") {
      return (
        <Button
          onClick={() => onOpenChange(false)}
          type="button"
          variant="outline"
        >
          {t("ads.entityChange.dialog.close")}
        </Button>
      )
    }
    const { preview } = step
    const canApply =
      preview.refused === null &&
      preview.previewToken !== null &&
      !structure.remove.isPending &&
      typed.trim() === (preview.name ?? name).trim()
    return (
      <>
        <Button
          disabled={structure.remove.isPending}
          onClick={() => onOpenChange(false)}
          type="button"
          variant="outline"
        >
          {t("ads.entityStructure.cancel")}
        </Button>
        {preview.refused === null ? (
          <Button
            disabled={!canApply}
            onClick={() => apply(preview)}
            type="button"
            variant="destructive"
          >
            {structure.remove.isPending ? (
              <Loader2Icon aria-hidden="true" className="animate-spin" />
            ) : null}
            {t("ads.entityStructure.delete.confirm")}
          </Button>
        ) : null}
      </>
    )
  }

  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ads.entityStructure.delete.title")}</DialogTitle>
          <DialogDescription>
            {t("ads.entityStructure.delete.description", {
              name,
              account: row.account.name ?? row.account.adAccountId,
            })}
          </DialogDescription>
        </DialogHeader>
        {body()}
        {message ? (
          <p className="text-destructive text-sm" role="alert">
            {message}
          </p>
        ) : null}
        <DialogFooter>{footer()}</DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
