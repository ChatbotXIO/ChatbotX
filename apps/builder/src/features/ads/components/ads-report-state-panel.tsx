"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Loader2Icon, MegaphoneIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { buildMessagingAdsToolPath } from "@/features/ads-campaign/lib/tool-path"
import type { FacebookAdsReturnTarget } from "@/features/ads-connect/lib/return-target"
import { useConnectMeta } from "@/features/integration-facebook-ads/hooks/use-connect-meta"
import {
  type AdsReportBlock,
  type AdsReportBlockReason,
  type BlockedReportOutcome,
  isRangeTooOldError,
  minutesOf,
  type RetryQuery,
} from "../lib/report-outcome"

type PanelCopyKey = AdsReportBlock | "notConnectedMember"

const copyKeyOf = (state: PanelCopyKey, part: "title" | "body"): string =>
  `ads.overview.states.${state}.${part}`

/** Bodies that replace the state's default one for these reasons (a throttle keeps the default). */
const REASON_BODY: Partial<Record<AdsReportBlockReason, string>> = {
  providerUnavailable: "ads.overview.states.unavailable.providerUnavailable",
  rateLimited: "ads.overview.states.unavailable.rateLimited",
}

/**
 * The body of a state. `tooManyAds` does not depend on the date range: with All
 * ad accounts one account is the way out, with one chosen there is none.
 */
function bodyKeyOf(
  block: PanelCopyKey,
  reason: AdsReportBlockReason | undefined,
  allAccounts: boolean,
): string {
  if (reason === "tooManyAds") {
    return allAccounts
      ? "ads.overview.states.tooLarge.tooManyAdsAllAccounts"
      : "ads.overview.states.tooLarge.tooManyAdsOneAccount"
  }
  return (reason && REASON_BODY[reason]) ?? copyKeyOf(block, "body")
}

/** Whether trying again can help: Facebook being down or this workspace's report budget, not a throttle (which lifts on its own) or a size. */
const canRetry = (
  block: AdsReportBlock,
  reason: AdsReportBlockReason | undefined,
) =>
  block === "failed" ||
  (block === "unavailable" &&
    (reason === "providerUnavailable" || reason === "rateLimited"))

/** A range before the stored history gets its own copy (no retry); anything else the generic load error. */
export function DeliveryError({ error }: { error: unknown }) {
  const t = useTranslations()
  return isRangeTooOldError(error) ? (
    <AdsReportStateNotice block="rangeTooOld" />
  ) : (
    <p className="text-destructive text-sm" role="alert">
      {t("messages.errorLoadingData")}
    </p>
  )
}

/** The state's own copy as a short inline message, for a card whose report is not ready while the page around it is. */
export function AdsReportStateNotice({
  allAccounts = false,
  block,
  reason,
  retry,
  retryAfterSeconds,
}: {
  /** No ad account is chosen: the report sums them all. */
  allAccounts?: boolean
  block: AdsReportBlock
  reason?: AdsReportBlockReason
  /** The card's query; Retry is offered only for a reason a retry can fix. */
  retry?: RetryQuery
  retryAfterSeconds?: number
}) {
  const t = useTranslations()
  return (
    <div className="flex flex-col items-center gap-1 py-6 text-center">
      <p className="font-medium text-sm">{t(copyKeyOf(block, "title"))}</p>
      {block === "noAds" ? null : (
        <p className="text-muted-foreground text-sm">
          {t(bodyKeyOf(block, reason, allAccounts), {
            minutes: minutesOf(retryAfterSeconds),
          })}
        </p>
      )}
      {retry && canRetry(block, reason) ? (
        <Button
          className="mt-2"
          disabled={retry.isFetching}
          onClick={() => retry.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {retry.isFetching ? <Loader2Icon className="animate-spin" /> : null}
          {t("actions.retry")}
        </Button>
      ) : null}
    </div>
  )
}

interface PanelAction {
  href?: string
  isBusy?: boolean
  labelKey: string
  onClick?: () => void
}

interface PanelActionContext {
  canManage: boolean
  clearFilters: () => void
  connect: () => void
  outcome: BlockedReportOutcome
  showLast7Days: () => void
  workspaceId: string
}

const retryAction = ({ outcome }: PanelActionContext): PanelAction => ({
  labelKey: "actions.retry",
  onClick: () => outcome.retry.refetch(),
  isBusy: outcome.retry.isFetching,
})

const clearFiltersAction = (ctx: PanelActionContext): PanelAction => ({
  labelKey: "ads.analytics.inboxFilter.clear",
  onClick: ctx.clearFilters,
})

/** The one button a state offers, if any: members never get the connect buttons. */
const PANEL_ACTIONS: Record<
  AdsReportBlock,
  (ctx: PanelActionContext) => PanelAction | null
> = {
  notConnected: (ctx) =>
    ctx.canManage
      ? { labelKey: "ads.overview.actions.connectMeta", onClick: ctx.connect }
      : null,
  reconnectRequired: (ctx) =>
    ctx.canManage
      ? { labelKey: "ads.overview.actions.reconnect", onClick: ctx.connect }
      : null,
  adAccountNotFound: () => null,
  // A shorter range cannot reduce the number of ads.
  tooLarge: (ctx) =>
    ctx.outcome.reason === "tooManyAds"
      ? null
      : {
          labelKey: "ads.overview.states.tooLarge.action",
          onClick: ctx.showLast7Days,
        },
  unavailable: (ctx) =>
    canRetry(ctx.outcome.block, ctx.outcome.reason) ? retryAction(ctx) : null,
  failed: retryAction,
  // No Retry: the same range fails the same way until the start date moves.
  rangeTooOld: () => null,
  // Creating an ad needs `ads`: a view-only member just reads the empty state.
  noAds: (ctx) =>
    ctx.canManage
      ? {
          labelKey: "ads.overview.states.noAds.action",
          href: buildMessagingAdsToolPath({ workspaceId: ctx.workspaceId }),
        }
      : null,
  noInboxMatch: clearFiltersAction,
  inboxesUnavailable: clearFiltersAction,
}

/** The one message a view shows in place of numbers, from a blocked `resolveReportOutcome`. */
export function AdsReportStatePanel({
  allAccounts,
  canManage,
  clearFilters,
  outcome,
  returnTo,
  showLast7Days,
  workspaceId,
}: {
  /** No ad account is chosen: the report sums them all. */
  allAccounts: boolean
  canManage: boolean
  clearFilters: () => void
  outcome: BlockedReportOutcome
  /** The page a connect or reconnect returns to. */
  returnTo: FacebookAdsReturnTarget
  showLast7Days: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const { connect, isPending } = useConnectMeta(workspaceId, returnTo)
  const { block, reason, retryAfterSeconds } = outcome
  const copyKey: PanelCopyKey =
    block === "notConnected" && !canManage ? "notConnectedMember" : block
  const action = PANEL_ACTIONS[block]({
    canManage,
    clearFilters,
    connect,
    outcome,
    showLast7Days,
    workspaceId,
  })

  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-2 px-4 py-10 text-center">
        <span
          aria-hidden="true"
          className="mb-2 grid size-16 place-items-center rounded-2xl bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
        >
          <MegaphoneIcon className="size-8" />
        </span>
        <h2 className="font-semibold text-lg">
          {t(copyKeyOf(copyKey, "title"))}
        </h2>
        {copyKey === "noAds" ? null : (
          <p className="max-w-prose text-muted-foreground text-sm">
            {t(bodyKeyOf(copyKey, reason, allAccounts), {
              minutes: minutesOf(retryAfterSeconds),
            })}
          </p>
        )}
        {action?.href ? (
          <Link
            className={buttonVariants({ className: "mt-3" })}
            href={action.href}
          >
            {t(action.labelKey)}
          </Link>
        ) : null}
        {action?.onClick ? (
          <Button
            className="mt-3"
            disabled={isPending || action.isBusy}
            onClick={action.onClick}
            type="button"
          >
            {action.isBusy ? <Loader2Icon className="animate-spin" /> : null}
            {t(action.labelKey)}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}
