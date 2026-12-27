"use client"

import type { StagedChange } from "@chatbotx.io/business/ads-entity-management/approval-schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import {
  APPROVAL_REFUSAL_KEYS,
  describeStagedChange,
  isCleanResult,
  STATE_KEYS,
  type StagedChangeDisplay,
  stagedChangeIds,
  stagedChangeParts,
} from "../lib/ads-approvals"
import { ENTITY_CHANGE_CODE_KEYS } from "../lib/ads-entity-change"
import { levelNounKey } from "../lib/ads-level-noun"
import { formatMoney } from "../lib/format-ads-metric"

const OPEN_LIMIT = 100
const CLOSED_LIMIT = 10
const OPEN_STATES = ["pending", "approving"] as const
const CLOSED_STATES = ["applied", "failed", "rejected", "expired"] as const
const REFETCH_MS = 60_000

type Decision = "approve" | "reject"

function StagedChangeRow({
  item,
  workspaceId,
}: {
  item: StagedChange
  workspaceId: string
}) {
  const t = useTranslations()
  const format = useFormatter()
  const locale = useLocale()
  const queryClient = useQueryClient()
  const decide = useMutation(
    orpc.adsAPI.decideStagedChange.mutationOptions({
      onSettled: () =>
        Promise.all([
          queryClient.invalidateQueries({
            queryKey: orpc.adsAPI.listStagedChanges.key(),
          }),
          // An approved change moved the objects and wrote history.
          queryClient.invalidateQueries({
            queryKey: orpc.adsAPI.listCampaignTree.key(),
          }),
          queryClient.invalidateQueries({
            queryKey: orpc.adsAPI.listChanges.key(),
          }),
        ]),
      onError: () => toast.error(t("ads.approvals.decideFailed")),
    }),
  )
  const reasonOf = (code: string | null): string =>
    code && code in ENTITY_CHANGE_CODE_KEYS
      ? t(
          ENTITY_CHANGE_CODE_KEYS[code as keyof typeof ENTITY_CHANGE_CODE_KEYS],
          { decimals: 2, minimum: "", seconds: 30 },
        )
      : t("ads.entityChange.code.providerRejected")
  // The first approve is not a confirmation of spend: when the spend guard asks for one (a raise far above usual) the change waits again, shows why, and the next approve confirms it.
  const needsSpendConfirmation = item.resultCode === "confirmSpendRequired"
  const send = async (decision: Decision) => {
    const answer = await decide.mutateAsync({
      workspaceId,
      id: item.id,
      decision,
      ...(decision === "approve" && needsSpendConfirmation
        ? { confirmSpend: true }
        : {}),
    })
    if (answer.refused) {
      toast.error(t(APPROVAL_REFUSAL_KEYS[answer.refused]))
    } else if (answer.state === "rejected") {
      toast.success(t("ads.approvals.rejectedDone"))
    } else if (answer.state === "applied") {
      // `applied` means something was sent: some rows can still have been refused or not confirmed.
      if (isCleanResult(answer.result)) {
        toast.success(t("ads.approvals.applied"))
      } else {
        toast.warning(t("ads.approvals.appliedPartly"))
      }
    } else if (answer.state === "failed") {
      toast.error(
        t("ads.approvals.failed", { reason: reasonOf(answer.resultCode) }),
      )
    } else if (answer.resultCode === "confirmSpendRequired") {
      // Not a failure: the change waits for the approver's spend confirmation (the button now says so).
      toast.warning(t("ads.approvals.spendConfirmNeeded"))
    } else {
      toast.error(
        t("ads.approvals.notYet", { reason: reasonOf(answer.resultCode) }),
      )
    }
  }
  // The approver reads names and money, not network ids and bare numbers: an object we hold shows its name with its id, an amount its account's currency.
  const objectOf = new Map(item.objects.map((object) => [object.id, object]))
  const display: StagedChangeDisplay = {
    object: (id) => {
      const name = objectOf.get(id)?.name
      return name ? t("ads.approvals.objectLabel", { name, id }) : id
    },
    amount: (amount, id) =>
      formatMoney(locale, Number(amount), objectOf.get(id)?.currency ?? null),
    time: (at) =>
      format.dateTime(new Date(at), {
        dateStyle: "medium",
        timeStyle: "short",
      }),
  }
  const description = describeStagedChange(item, display)
  const level = item.level as "campaign" | "adSet" | "ad"
  const text = t(description.key, {
    ...description.values,
    level: t(levelNounKey(level, null), { count: 1 }),
  })
  const isOpen = item.state === "pending"
  const parts = stagedChangeParts(item, display)
  const ids = stagedChangeIds(item, display)
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-3 py-3"
      data-state={item.state}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className="break-words text-sm">{text}</span>
        {parts.length > 0 ? (
          <ul className="list-disc pl-5 text-muted-foreground text-xs">
            {parts.map((part) => (
              <li className="break-words" key={`${part.values.id}-${part.key}`}>
                {t(part.key, {
                  ...part.values,
                  level: t(levelNounKey(level, null), { count: 1 }),
                })}
              </li>
            ))}
          </ul>
        ) : null}
        {ids.length > 0 ? (
          <span className="break-all text-muted-foreground text-xs">
            {ids.join(", ")}
          </span>
        ) : null}
        {isOpen && needsSpendConfirmation ? (
          <span className="text-xs" role="status">
            {reasonOf(item.resultCode)}
          </span>
        ) : null}
        <span className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          <Badge variant="outline">{t(STATE_KEYS[item.state])}</Badge>
          {item.proposedByYou ? <span>{t("ads.approvals.yours")}</span> : null}
          {isOpen ? (
            <span>
              {t("ads.approvals.expires", {
                date: format.dateTime(new Date(item.expiresAt), {
                  dateStyle: "medium",
                }),
              })}
            </span>
          ) : null}
          {item.state === "failed" ? (
            <span>{reasonOf(item.resultCode)}</span>
          ) : null}
        </span>
      </div>
      {isOpen ? (
        <div className="flex gap-2">
          {item.canDecide ? (
            <Button
              disabled={decide.isPending}
              onClick={() => send("approve").catch(() => undefined)}
              size="sm"
              type="button"
            >
              {needsSpendConfirmation
                ? t("ads.approvals.approveConfirm")
                : t("ads.approvals.approve")}
            </Button>
          ) : null}
          {item.canDecide || item.proposedByYou ? (
            <Button
              disabled={decide.isPending}
              onClick={() => send("reject").catch(() => undefined)}
              size="sm"
              type="button"
              variant="outline"
            >
              {item.proposedByYou
                ? t("ads.approvals.withdraw")
                : t("ads.approvals.reject")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/**
 * The changes waiting for a second person's approval (and the member's own
 * proposals with how they ended). Draws nothing while there is nothing to show
 * and a skeleton only while the first read is on its way.
 */
export function AdsStagedChangesCard({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  // Waiting changes are read on their own (a long history of closed ones must never push a waiting one out of a page), then this member's own that closed.
  const open = useQuery(
    orpc.adsAPI.listStagedChanges.queryOptions({
      input: { workspaceId, state: [...OPEN_STATES], limit: OPEN_LIMIT },
      refetchInterval: REFETCH_MS,
      retry: 1,
    }),
  )
  const closed = useQuery(
    orpc.adsAPI.listStagedChanges.queryOptions({
      input: {
        workspaceId,
        state: [...CLOSED_STATES],
        mine: true,
        limit: CLOSED_LIMIT,
      },
      refetchInterval: REFETCH_MS,
      retry: 1,
    }),
  )
  if (open.isError || closed.isError) {
    return (
      <p className="px-4 text-sm" role="alert">
        {t("ads.approvals.loadFailed")}
      </p>
    )
  }
  if (!(open.data && closed.data)) {
    return (
      <Card aria-busy="true" data-testid="staged-changes-card">
        <CardContent className="flex flex-col gap-3">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-10 w-full" />
        </CardContent>
      </Card>
    )
  }
  const items: StagedChange[] = [...open.data.items, ...closed.data.items]
  if (items.length === 0) {
    return null
  }
  return (
    <Card data-testid="staged-changes-card">
      <CardHeader>
        <CardTitle>{t("ads.approvals.title")}</CardTitle>
        <CardDescription>{t("ads.approvals.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {items.map((item) => (
            <StagedChangeRow
              item={item}
              key={item.id}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
