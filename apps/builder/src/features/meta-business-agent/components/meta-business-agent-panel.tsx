"use client"

import { countDoneChecklistItems } from "@chatbotx.io/business/meta-business-agent/schema"
import { useMutation, useQuery } from "@tanstack/react-query"
import { ExternalLinkIcon, InfoIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import {
  getErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import type { MetaLinks } from "../lib/meta-links"
import {
  AgentChecklist,
  type ChecklistRowId,
  isStoreBusy,
} from "./agent-checklist"
import { AgentPanelSkeleton } from "./agent-panel-skeleton"
import {
  type AgentCardState,
  AgentStatusCard,
  isAgentState,
} from "./agent-status-card"
import { AgentTestChat } from "./agent-test-chat"
import { BusinessInfoDialog } from "./business-info-dialog"
import { DisableAgentDialog } from "./disable-agent-dialog"
import { EnableAgentDialog } from "./enable-agent-dialog"
import { FaqsDialog } from "./faqs-dialog"
import { InstructionsDialog } from "./instructions-dialog"
import {
  DisconnectStoreDialog,
  StoreConnectionDialog,
} from "./store-connection-dialog"

type MetaBusinessAgentPanelProps = {
  workspaceId: string
  inboxId: string
  integrationWhatsappId: string
  /** Display form of the number, shown in the go-live confirmation. */
  phoneNumber: string
  canManage: boolean
  links: MetaLinks
}

type PanelDialog = ChecklistRowId | "enable" | "disable" | "disconnectStore"

/**
 * Meta takes a moment to prepare a new agent, and a store connection changes in
 * the worker: re-read the overview on this interval, for a bounded time.
 */
const POLL_MS = 4000
const POLL_TIMEOUT_MS = 90_000

const LOAD_FAILURE_CODES = [
  "metaBusinessAgentRateLimited",
  "metaBusinessAgentUnavailable",
]

export function MetaBusinessAgentPanel({
  workspaceId,
  inboxId,
  integrationWhatsappId,
  phoneNumber,
  canManage,
  links,
}: MetaBusinessAgentPanelProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [dialog, setDialog] = useState<PanelDialog | null>(null)
  const [setUpAt, setSetUpAt] = useState<number | null>(null)
  // When the store connection was first seen connecting/disconnecting; bounds
  // the poll below. Reset once the status settles.
  const storeBusySince = useRef<number | null>(null)
  const ids = { workspaceId, inboxId }

  const isWaitingForAgent = (status: string | undefined) =>
    setUpAt !== null &&
    status === "notSetUp" &&
    Date.now() - setUpAt < POLL_TIMEOUT_MS

  const overview = useQuery(
    orpc.metaBusinessAgentAPIs.get.queryOptions({
      input: ids,
      refetchInterval: (query) => {
        if (isWaitingForAgent(query.state.data?.status)) {
          return POLL_MS
        }
        // A remote cleanup finishes in the worker, so nothing else would
        // refetch the overview: watch the transition, for a bounded time.
        const store = query.state.data?.checklist?.storeConnection.status
        if (store === undefined || !isStoreBusy(store)) {
          storeBusySince.current = null
          return false
        }
        storeBusySince.current ??= Date.now()
        return Date.now() - storeBusySince.current < POLL_TIMEOUT_MS
          ? POLL_MS
          : false
      },
    }),
  )

  const setup = useMutation(
    orpc.metaBusinessAgentAPIs.setup.mutationOptions({
      onSuccess: async (data) => {
        setSetUpAt(data.status === "notSetUp" ? Date.now() : null)
        await invalidate("agent")
      },
      // Onboarding may have succeeded at Meta before a later step failed.
      onError: async (error) => {
        toast.error(errorMessage(error))
        await invalidate("agent")
      },
    }),
  )

  if (overview.isPending) {
    return <AgentPanelSkeleton />
  }

  const data = overview.data
  const checklist = data?.checklist ?? null
  const hasAgent = data !== undefined && isAgentState(data.status)

  const cardState = ((): AgentCardState => {
    if (!data) {
      return "loadFailed"
    }
    if (setup.isPending || isWaitingForAgent(data.status)) {
      return "preparing"
    }
    return data.status
  })()

  const loadFailureCode = getErrorCode(overview.error)
  const loadErrorMessage =
    overview.isError &&
    loadFailureCode !== null &&
    LOAD_FAILURE_CODES.includes(loadFailureCode)
      ? errorMessage(overview.error)
      : null

  // A dialog only closes itself: a late success from a dialog the user already
  // left must not close whichever dialog is open now.
  const dialogProps = (name: PanelDialog) => ({
    open: dialog === name,
    onOpenChange: (open: boolean) => {
      if (!open) {
        setDialog((current) => (current === name ? null : current))
      }
    },
    workspaceId,
    inboxId,
  })

  return (
    <div
      className={
        hasAgent
          ? "grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]"
          : "grid grid-cols-1 gap-6"
      }
    >
      <div className="flex flex-col gap-6">
        <AgentStatusCard
          canManage={canManage}
          doneCount={checklist ? countDoneChecklistItems(checklist) : 0}
          isCheckingAgain={overview.isFetching}
          loadErrorMessage={loadErrorMessage}
          onCheckAgain={() => overview.refetch()}
          onGoLive={() => setDialog("enable")}
          onSetUp={() => setup.mutate(ids)}
          onTurnOff={() => setDialog("disable")}
          reconnectUrl={`/space/${workspaceId}/whatsapps/${integrationWhatsappId}/settings`}
          state={cardState}
          unavailableReason={data?.unavailableReason ?? null}
          whatsappManagerUrl={links.whatsappManager}
        />
        {hasAgent && checklist ? (
          <>
            <AgentChecklist
              canManage={canManage}
              checklist={checklist}
              onDisconnectStore={() => setDialog("disconnectStore")}
              onOpen={setDialog}
            />
            <p className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-muted-foreground text-sm">
              <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>
                {t.rich("metaBusinessAgent.note", {
                  manager: (chunks) => (
                    <Link
                      className="text-primary underline underline-offset-4"
                      href={links.whatsappManager}
                      rel="noopener"
                      target="_blank"
                    >
                      {chunks}
                      <ExternalLinkIcon
                        aria-hidden
                        className="ml-1 inline size-3.5 align-text-bottom"
                      />
                    </Link>
                  ),
                })}
              </span>
            </p>
          </>
        ) : null}
      </div>
      {hasAgent ? (
        <AgentTestChat
          canManage={canManage}
          inboxId={inboxId}
          onAddBusinessInfo={() => setDialog("businessInfo")}
          workspaceId={workspaceId}
        />
      ) : null}
      <BusinessInfoDialog {...dialogProps("businessInfo")} />
      <FaqsDialog {...dialogProps("faqs")} />
      <InstructionsDialog {...dialogProps("instructions")} />
      <StoreConnectionDialog {...dialogProps("storeConnection")} />
      <DisconnectStoreDialog {...dialogProps("disconnectStore")} />
      <EnableAgentDialog
        {...dialogProps("enable")}
        integrationWhatsappId={integrationWhatsappId}
        links={links}
        phoneNumber={phoneNumber}
      />
      <DisableAgentDialog {...dialogProps("disable")} />
    </div>
  )
}
