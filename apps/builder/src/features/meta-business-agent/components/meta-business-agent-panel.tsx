"use client"

import {
  CHECKLIST_ITEM_DONE,
  countDoneEssentialItems,
  ESSENTIAL_CHECKLIST_ITEMS,
} from "@chatbotx.io/business/meta-business-agent/schema"
import { useMutation, useQuery } from "@tanstack/react-query"
import { ExternalLinkIcon, InfoIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useGoLiveProgress } from "../hooks/use-go-live-progress"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import { useTriedTestChat } from "../hooks/use-tried-test-chat"
import {
  getErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import { GO_LIVE_STEP_INDEX, isEveryoneLocked } from "../lib/go-live"
import type { MetaLinks } from "../lib/meta-links"
import {
  type AgentCardState,
  type CardActionId,
  isAgentState,
  resolveAgentStateKey,
  resolveCardActions,
  resolveInstructionsStatus,
} from "../lib/panel-state"
import { POLL_BOUNDS, useBoundedRefetchInterval } from "../lib/polling"
import {
  isStoreBusyStatus,
  type SetupRowId,
  type SetupSummary,
} from "../lib/setup-rows"
import type { AgentOverviewResource } from "../schema/agent"
import { AgentPanelSkeleton } from "./agent-panel-skeleton"
import { AgentSetupSections } from "./agent-setup-sections"
import { AgentStatusCard } from "./agent-status-card"
import { AgentTestChat, TEST_CHAT_ID } from "./agent-test-chat"
import { AudienceDialog } from "./audience-dialog"
import { BehaviourDialog } from "./behaviour-dialog"
import { BusinessInfoDialog } from "./business-info-dialog"
import { ConnectionsDialog } from "./connections-dialog"
import { DisableAgentDialog } from "./disable-agent-dialog"
import { FaqsDialog } from "./faqs-dialog"
import { FilesDialog } from "./files-dialog"
import { GoLiveStepsDialog } from "./go-live-steps-dialog"
import { InstructionsDialog } from "./instructions-dialog"
import {
  DisconnectStoreDialog,
  StoreConnectionDialog,
} from "./store-connection-dialog"
import { UsageLimitsDialog } from "./usage-limits-dialog"
import { WebsitesDialog } from "./websites-dialog"

type MetaBusinessAgentPanelProps = {
  workspaceId: string
  inboxId: string
  integrationWhatsappId: string
  /** Display form of the number, shown in the go-live steps. */
  phoneNumber: string
  canManage: boolean
  links: MetaLinks
}

type PanelDialog = SetupRowId | "goLive" | "disable" | "disconnectStore"

const LOAD_FAILURE_CODES = [
  "metaBusinessAgentRateLimited",
  "metaBusinessAgentUnavailable",
]

/** Where a card button leads: a dialog (and go-live step), or one of the panel's own actions. */
type CardActionTarget = { dialog: PanelDialog; goLiveStep?: number }

const CARD_ACTION_TARGETS = {
  addBusinessInfo: { dialog: "businessInfo" },
  addFaqs: { dialog: "faqs" },
  addInstructions: { dialog: "instructions" },
  editInstructions: { dialog: "instructions" },
  addPhoneAsTestNumber: { dialog: "audience" },
  addTestNumber: { dialog: "audience" },
  turnOnForTestNumbers: {
    dialog: "goLive",
    goLiveStep: GO_LIVE_STEP_INDEX.turnOn,
  },
  messageFromTestPhone: {
    dialog: "goLive",
    goLiveStep: GO_LIVE_STEP_INDEX.testPhone,
  },
  answerEveryone: { dialog: "goLive", goLiveStep: GO_LIVE_STEP_INDEX.everyone },
  turnOff: { dialog: "disable" },
} as const satisfies Partial<Record<CardActionId, CardActionTarget>>

type DialogAction = keyof typeof CARD_ACTION_TARGETS

const isDialogAction = (action: CardActionId): action is DialogAction =>
  Object.hasOwn(CARD_ACTION_TARGETS, action)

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
  const { hasTried: hasTriedTestChat, markTried: markTestChatTried } =
    useTriedTestChat(inboxId)
  const ids = { workspaceId, inboxId }

  // Meta takes a moment to prepare a new agent, and a store connection changes
  // in the worker (a remote cleanup finishes there, so nothing else would
  // refetch the overview): watch both, for a bounded time each.
  const setupPoll = useBoundedRefetchInterval(
    POLL_BOUNDS.agentSetup,
    (data: AgentOverviewResource | undefined) =>
      setUpAt !== null && data?.status === "notSetUp",
  )
  const storePoll = useBoundedRefetchInterval(
    POLL_BOUNDS.storeConnection,
    (data: AgentOverviewResource | undefined) =>
      data?.checklist != null &&
      isStoreBusyStatus(data.checklist.storeConnection.status),
  )
  const websitePoll = useBoundedRefetchInterval(
    POLL_BOUNDS.websiteCrawl,
    (data: SetupSummary | undefined) =>
      data?.websites.state === "ready" &&
      data.websites.reading + data.websites.stillReading > 0,
  )

  const overview = useQuery(
    orpc.metaBusinessAgentAPIs.get.queryOptions({
      input: ids,
      refetchInterval: (query) => {
        const setupInterval = setupPoll.refetchInterval(query)
        const storeInterval = storePoll.refetchInterval(query)
        return setupInterval || storeInterval
      },
    }),
  )
  const data = overview.data
  const hasAgent = data !== undefined && isAgentState(data.status)
  const isOn = data?.status === "live" || data?.status === "liveForTestNumbers"
  const goLive = useGoLiveProgress(isOn)

  // A site added or changed in its dialog starts a new bounded window.
  const isWebsitesDialogOpen = dialog === "websites"
  // biome-ignore lint/correctness/useExhaustiveDependencies: restart on open and close only
  useEffect(() => {
    websitePoll.restart()
  }, [isWebsitesDialogOpen])

  const summary = useQuery(
    orpc.metaBusinessAgentAPIs.getSetupSummary.queryOptions({
      enabled: hasAgent,
      input: ids,
      refetchInterval: websitePoll.refetchInterval,
    }),
  )

  const setup = useMutation(
    orpc.metaBusinessAgentAPIs.setup.mutationOptions({
      onSuccess: async (result) => {
        setSetUpAt(result.status === "notSetUp" ? Date.now() : null)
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

  const checklist = data?.checklist ?? null
  const essentialsDone = checklist ? countDoneEssentialItems(checklist) : 0
  const firstMissingEssential =
    checklist === null
      ? null
      : (ESSENTIAL_CHECKLIST_ITEMS.find(
          (item) => !CHECKLIST_ITEM_DONE[item](checklist),
        ) ?? null)
  const instructionsStatus = checklist
    ? resolveInstructionsStatus(checklist.instructions)
    : "none"
  const testNumbers = summary.data?.testNumbers
  const testNumberCount =
    testNumbers?.state === "ready" ? testNumbers.count : null

  const cardState = ((): AgentCardState => {
    if (!data) {
      return "loadFailed"
    }
    if (setup.isPending) {
      return "preparing"
    }
    if (setUpAt !== null && data.status === "notSetUp") {
      return setupPoll.isExhausted() ? "preparingStale" : "preparing"
    }
    return data.status
  })()
  const agentState = resolveAgentStateKey({
    state: cardState,
    essentialsDone,
    essentialsTotal: ESSENTIAL_CHECKLIST_ITEMS.length,
    instructionsStatus,
    testNumberCount,
    hasTriedTestChat,
  })
  const actions = agentState
    ? resolveCardActions(
        agentState,
        firstMissingEssential,
        canManage,
        instructionsStatus,
      )
    : { primary: null, secondary: null }

  const loadFailureCode = getErrorCode(overview.error)
  const loadErrorMessage =
    overview.isError &&
    loadFailureCode !== null &&
    LOAD_FAILURE_CODES.includes(loadFailureCode)
      ? errorMessage(overview.error)
      : null

  const scrollToTestChat = () =>
    document
      .getElementById(TEST_CHAT_ID)
      ?.scrollIntoView?.({ behavior: "smooth", block: "center" })

  const onCardAction = (action: CardActionId) => {
    if (action === "setUp") {
      setup.mutate(ids)
    } else if (action === "checkAgain") {
      // A new bounded window: the poll gave up while Meta was still preparing.
      setupPoll.restart()
      overview.refetch()
    } else if (action === "tryTestChat") {
      scrollToTestChat()
    } else if (isDialogAction(action)) {
      const target: CardActionTarget = CARD_ACTION_TARGETS[action]
      if (target.goLiveStep !== undefined) {
        goLive.goTo(target.goLiveStep)
      }
      setDialog(target.dialog)
    }
  }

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
  const adminDialogProps = (name: PanelDialog) => ({
    ...dialogProps(name),
    canManage,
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
          agentState={agentState}
          canManage={canManage}
          essentialsDone={essentialsDone}
          essentialsTotal={ESSENTIAL_CHECKLIST_ITEMS.length}
          isCheckingAgain={overview.isFetching}
          loadErrorMessage={loadErrorMessage}
          onAction={onCardAction}
          primary={actions.primary}
          reconnectUrl={`/space/${workspaceId}/whatsapps/${integrationWhatsappId}/settings`}
          secondary={actions.secondary}
          state={cardState}
          testNumberCount={testNumberCount}
          unavailableReason={data?.unavailableReason ?? null}
          whatsappManagerUrl={links.whatsappManager}
        />
        {hasAgent && checklist && data ? (
          <>
            <AgentSetupSections
              canManage={canManage}
              checklist={checklist}
              inboxId={inboxId}
              isStoreCheckStale={
                isStoreBusyStatus(checklist.storeConnection.status) &&
                storePoll.isExhausted()
              }
              isWebsiteCheckStale={websitePoll.isExhausted()}
              links={links}
              onCheckStoreAgain={() => {
                storePoll.restart()
                overview.refetch()
              }}
              onCheckWebsitesAgain={() => {
                websitePoll.restart()
                summary.refetch()
              }}
              onDisconnectStore={() => setDialog("disconnectStore")}
              onOpen={setDialog}
              status={data.status}
              summary={summary.data}
              workspaceId={workspaceId}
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
          onAddFaq={() => setDialog("faqs")}
          onReplyReceived={markTestChatTried}
          workspaceId={workspaceId}
        />
      ) : null}
      <BusinessInfoDialog {...dialogProps("businessInfo")} />
      <FaqsDialog {...dialogProps("faqs")} />
      <InstructionsDialog {...dialogProps("instructions")} />
      <StoreConnectionDialog {...dialogProps("storeConnection")} />
      <DisconnectStoreDialog {...dialogProps("disconnectStore")} />
      <FilesDialog {...adminDialogProps("files")} />
      <WebsitesDialog {...adminDialogProps("websites")} />
      <ConnectionsDialog {...adminDialogProps("connections")} />
      <AudienceDialog
        {...adminDialogProps("audience")}
        isEveryoneLocked={isEveryoneLocked(isOn, goLive.verification)}
        links={links}
        onCheckRouting={() => {
          goLive.goTo(GO_LIVE_STEP_INDEX.turnOn)
          setDialog("goLive")
        }}
      />
      <BehaviourDialog {...adminDialogProps("behaviour")} />
      <UsageLimitsDialog {...adminDialogProps("usageLimits")} />
      <GoLiveStepsDialog
        {...dialogProps("goLive")}
        integrationWhatsappId={integrationWhatsappId}
        isOn={isOn}
        links={links}
        onOpenAudience={() => setDialog("audience")}
        onTryTestChat={scrollToTestChat}
        phoneNumber={phoneNumber}
        progress={goLive}
        summary={summary.data}
      />
      <DisableAgentDialog {...dialogProps("disable")} />
    </div>
  )
}
