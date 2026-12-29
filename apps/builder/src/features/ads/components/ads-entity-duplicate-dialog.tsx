"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import {
  type DuplicateEntityResult,
  META_SYNC_DEEP_COPY_MAX_ADS,
} from "@chatbotx.io/business/ads-entity-management/entity-structure-schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { entityTargetOf } from "../hooks/use-ads-entity-change"
import { useAdsEntityStructure } from "../hooks/use-ads-entity-structure"
import {
  idempotencyKeyOf,
  operationAnswered,
} from "../lib/ads-entity-structure-keys"
import { useEntityCodeText } from "./ads-entity-result"

const NO_DETAILS = {
  currency: null,
  decimals: 2,
  minimumBudget: null,
} as const

/**
 * Make a paused copy of a campaign, ad set or ad. The copy always starts off,
 * so nothing here can start spending; turning it on is the status switch. A
 * campaign or an ad set can take what is inside along, up to Meta's limit of
 * three ads for one call. An answer that cannot be confirmed says so in words:
 * the person checks Ads Manager, and nothing is sent again.
 */
export function AdsEntityDuplicateDialog({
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
  const deepId = useId()
  const [isDeep, setDeep] = useState(false)
  const [result, setResult] = useState<DuplicateEntityResult | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const name = row.name ?? row.key
  const ads = row.childCounts?.ads ?? 0
  // TikTok's copy task always carries what is inside the campaign.
  const isMeta = row.network === "meta"
  const canDeepCopy = isMeta && row.level !== "ad" && ads > 0
  const isTooLarge = ads > META_SYNC_DEEP_COPY_MAX_ADS

  const apply = async () => {
    setMessage(null)
    const deepCopy = isMeta ? canDeepCopy && isDeep : true
    // The key outlives this dialog until an answer comes: asking again after a lost answer replays the first call, it never makes a second copy.
    const operation = `duplicate:${workspaceId}:${row.network}:${row.level}:${row.key}:${deepCopy}`
    try {
      const answer = await structure.duplicate.mutateAsync({
        ...entityTargetOf(workspaceId, row),
        ...(deepCopy ? { deepCopy: true } : {}),
        idempotencyKey: idempotencyKeyOf(operation),
      })
      operationAnswered(operation)
      setResult(answer.result)
    } catch {
      // No answer: a copy may exist.
      setMessage(t("ads.entityStructure.duplicate.noAnswer"))
    }
  }

  const resultText = (answer: DuplicateEntityResult): string => {
    switch (answer.outcome) {
      case "created":
        return t("ads.entityStructure.duplicate.created")
      case "accepted":
        return t("ads.entityStructure.duplicate.accepted")
      case "unverified":
        return t("ads.entityStructure.duplicate.unverified")
      case "rejected":
        return answer.code
          ? codeText(answer.code, {
              ...NO_DETAILS,
              seconds: answer.retryAfterSeconds ?? null,
            })
          : t("ads.entityChange.code.providerRejected")
      default:
        return answer.outcome satisfies never
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ads.entityStructure.duplicate.title")}</DialogTitle>
          <DialogDescription>
            {t("ads.entityStructure.duplicate.description", {
              name,
              account: row.account.name ?? row.account.adAccountId,
            })}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <p className="text-sm" data-outcome={result.outcome} role="status">
            {resultText(result)}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              {t(
                isMeta
                  ? "ads.entityStructure.duplicate.paused"
                  : "ads.entityStructure.duplicate.pausedTask",
              )}
            </p>
            {canDeepCopy ? (
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Checkbox
                    checked={isDeep}
                    disabled={isTooLarge || structure.duplicate.isPending}
                    id={deepId}
                    onCheckedChange={(next) => setDeep(next === true)}
                  />
                  <Label htmlFor={deepId}>
                    {t("ads.entityStructure.duplicate.deepCopy")}
                  </Label>
                </div>
                {isTooLarge ? (
                  <p className="text-muted-foreground text-xs">
                    {t("ads.entityStructure.duplicate.deepCopyTooLarge", {
                      max: META_SYNC_DEEP_COPY_MAX_ADS,
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        {message ? (
          <p className="text-destructive text-sm" role="alert">
            {message}
          </p>
        ) : null}
        <DialogFooter>
          {result ? (
            <Button onClick={() => onOpenChange(false)} type="button">
              {t("ads.entityChange.dialog.close")}
            </Button>
          ) : (
            <>
              <Button
                disabled={structure.duplicate.isPending}
                onClick={() => onOpenChange(false)}
                type="button"
                variant="outline"
              >
                {t("ads.entityStructure.cancel")}
              </Button>
              <Button
                disabled={structure.duplicate.isPending}
                onClick={apply}
                type="button"
              >
                {structure.duplicate.isPending ? (
                  <Loader2Icon aria-hidden="true" className="animate-spin" />
                ) : null}
                {t("ads.entityStructure.duplicate.confirm")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
