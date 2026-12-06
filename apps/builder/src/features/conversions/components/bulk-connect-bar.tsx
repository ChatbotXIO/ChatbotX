"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { startBulkCapiConnectAction } from "../actions/destination"
import type { BulkConnectSelectionState } from "../hooks/use-bulk-connect-selection"
import { disabledReasonFor } from "../lib/access"
import {
  bulkChannelOf,
  bulkConnectLabelKey,
  bulkSelectionsOf,
} from "../lib/bulk-connect"
import { rememberBulkTargets } from "../lib/bulk-targets"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"

/** The row's checkbox; nothing for a destination that cannot be bulk-connected (WhatsApp, Google, already connected). */
export function BulkSelectCheckbox({
  item,
  state,
}: {
  item: Pick<
    ConversionDestinationItem,
    "channel" | "destinationKey" | "integrationId" | "name" | "setup"
  >
  state: BulkConnectSelectionState
}) {
  const t = useTranslations()
  const access = useConversionsAccess()
  if (!bulkChannelOf(item)) {
    return null
  }
  return (
    <Checkbox
      aria-label={t("conversions.bulk.select", { name: item.name })}
      checked={state.isSelected(item.destinationKey)}
      disabled={disabledReasonFor(access, "admin") !== null}
      onCheckedChange={() => state.toggle(item)}
    />
  )
}

/**
 * The sticky "Connect N Messenger Pages" action: one Facebook confirmation for
 * the ticked destinations of one channel. Super admin only, like every connect.
 */
export function BulkConnectBar({
  state,
}: {
  state: BulkConnectSelectionState
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const disabledReason = disabledReasonFor(access, "admin")
  const connect = useAction(
    startBulkCapiConnectAction.bind(null, workspaceId),
    {
      // The server's own text is English: say only what the member can act on.
      onError: () => {
        toast.error(t("conversions.error.actionFailed"))
      },
    },
  )
  const { selection } = state
  if (!selection) {
    return null
  }

  return (
    <section
      aria-label={t("conversions.bulk.barLabel")}
      className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3 shadow-lg"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="font-medium text-sm">
          {t("conversions.bulk.selected", { count: selection.items.length })}
        </p>
        <p className="text-muted-foreground text-xs">
          {t("conversions.bulk.oneConfirmation")}
        </p>
        {state.hasSplit ? (
          <p className="text-muted-foreground text-xs" role="status">
            {t("conversions.bulk.split")}
          </p>
        ) : null}
        <DisabledReasonHint reason={disabledReason} />
      </div>
      <div className="flex items-center gap-2">
        <Button onClick={state.clear} size="sm" type="button" variant="ghost">
          {t("actions.clear")}
        </Button>
        <Button
          disabled={disabledReason !== null || connect.isPending}
          onClick={() => {
            rememberBulkTargets(
              workspaceId,
              selection.items.map(({ destinationKey }) => destinationKey),
            )
            connect.execute({ selections: bulkSelectionsOf(selection) })
          }}
          type="button"
        >
          {connect.isPending ? <Loader2Icon className="animate-spin" /> : null}
          {t(bulkConnectLabelKey[selection.channel], {
            count: selection.items.length,
          })}
        </Button>
      </div>
    </section>
  )
}
