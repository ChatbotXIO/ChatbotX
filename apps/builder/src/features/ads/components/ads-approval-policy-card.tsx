"use client"

import type { AdsApprovalCategory } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"

const CATEGORIES = [
  {
    category: "money",
    label: "ads.approvalPolicy.money",
    hint: "ads.approvalPolicy.moneyHint",
  },
  {
    category: "delete",
    label: "ads.approvalPolicy.delete",
    hint: "ads.approvalPolicy.deleteHint",
  },
] as const satisfies readonly {
  category: AdsApprovalCategory
  label: string
  hint: string
}[]

/** The saved policy's form; it starts from what is saved and keeps what the person ticks until saved. */
function ApprovalPolicyForm({
  saved,
  workspaceId,
}: {
  saved: AdsApprovalCategory[]
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const formId = useId()
  const [selected, setSelected] = useState<ReadonlySet<AdsApprovalCategory>>(
    new Set(saved),
  )
  const save = useMutation(
    orpc.adsAPI.setApprovalPolicy.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({
          queryKey: orpc.adsAPI.getApprovalPolicy.key(),
        })
        toast.success(t("ads.approvalPolicy.saved"))
      },
      onError: () => toast.error(t("ads.approvalPolicy.saveFailed")),
    }),
  )
  const toggle = (category: AdsApprovalCategory, isOn: boolean) =>
    setSelected((current) => {
      const next = new Set(current)
      if (isOn) {
        next.add(category)
      } else {
        next.delete(category)
      }
      return next
    })
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate({ workspaceId, requiredFor: [...selected] })
      }}
    >
      {CATEGORIES.map(({ category, label, hint }) => (
        <div className="flex items-start gap-3" key={category}>
          <Checkbox
            checked={selected.has(category)}
            id={`${formId}-${category}`}
            onCheckedChange={(isOn) => toggle(category, isOn === true)}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${formId}-${category}`}>{t(label)}</Label>
            <p className="text-muted-foreground text-xs">{t(hint)}</p>
          </div>
        </div>
      ))}
      <div>
        <Button disabled={save.isPending} type="submit">
          {t("ads.approvalPolicy.save")}
        </Button>
      </div>
    </form>
  )
}

/**
 * Which kinds of ad change need a second person's approval, for the
 * workspace's super admin only (the page does not draw the card for anyone
 * else; the API refuses them too). Off by default.
 */
export function AdsApprovalPolicyCard({
  workspaceId,
}: {
  workspaceId: string
}) {
  const t = useTranslations()
  const query = useQuery(
    orpc.adsAPI.getApprovalPolicy.queryOptions({
      input: { workspaceId },
      retry: 1,
    }),
  )
  const body = () => {
    if (query.isError) {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm" role="alert">
            {t("ads.approvalPolicy.loadFailed")}
          </span>
          <Button
            onClick={() => query.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("ads.time.error.retry")}
          </Button>
        </div>
      )
    }
    if (!query.data) {
      return (
        <div aria-busy="true" className="flex flex-col gap-3">
          <Skeleton className="h-5 w-64" />
          <Skeleton className="h-5 w-48" />
        </div>
      )
    }
    return (
      <ApprovalPolicyForm
        // A save from another tab replaces the form with what is saved.
        key={query.data.requiredFor.join(",")}
        saved={query.data.requiredFor}
        workspaceId={workspaceId}
      />
    )
  }
  return (
    <Card data-testid="approval-policy-card">
      <CardHeader>
        <CardTitle>{t("ads.approvalPolicy.title")}</CardTitle>
        <CardDescription>{t("ads.approvalPolicy.description")}</CardDescription>
      </CardHeader>
      <CardContent>{body()}</CardContent>
    </Card>
  )
}
