"use client"

import { Loader2Icon, MessagesSquareIcon, UserRoundIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { ContactInboxPanel } from "../contacts/contact-inbox-panel"
import { DisableBotPopover } from "../conversations/components/disable-bot-popover"
import ConversationList from "../conversations/conversation-list"
import { useRerenderAtBotResume } from "../conversations/hooks/use-rerender-at-bot-resume"
import { useThreadControl } from "../conversations/hooks/use-thread-control"
import { useThreadReadTracking } from "../conversations/hooks/use-thread-read-tracking"
import type { ConversationResource } from "../conversations/schema/resource"
import { isConversationActive } from "../conversations/utils/bot-state"
import { MessageInput } from "../messages/components/message-input"
import MessageHead from "../messages/message-head"
import { MessageList } from "../messages/message-list"
import { useChatStore } from "./store/chat-store-provider"

/**
 * The inbox's three panes, split out of `chat-layout` so the layout file only
 * decides *where* they go. `chat-layout` renders one pane at a time below the
 * mobile breakpoint and all three side by side above it; the panes themselves
 * know nothing about which arrangement they are in.
 */

export type PaneState = {
  activeConversation: ConversationResource | null
  isResolvingConversation: boolean
  shouldShowEmptyState: boolean
}

function PaneEmptyState({
  description,
  icon,
  title,
}: {
  description: string
  icon: ReactNode
  title: string
}) {
  return (
    <div
      aria-live="polite"
      className="flex h-full w-full flex-col items-center justify-center px-6 text-center"
    >
      <div className="mb-4 flex size-14 items-center justify-center rounded-full bg-muted">
        {icon}
      </div>
      <h3 className="font-semibold text-base">{title}</h3>
      <p className="mt-1 max-w-sm text-muted-foreground text-sm">
        {description}
      </p>
    </div>
  )
}

export function ConversationListPane({
  canViewEmailAndPhone,
  hasStore,
  workspaceId,
}: {
  canViewEmailAndPhone: boolean
  hasStore: boolean
  workspaceId: string
}) {
  return (
    <ConversationList
      canViewEmailAndPhone={canViewEmailAndPhone}
      hasStore={hasStore}
      workspaceId={workspaceId}
    />
  )
}

export function MessageThreadPane({
  activeConversation,
  isResolvingConversation,
  onBack,
  onOpenContact,
  shouldShowEmptyState,
  workspaceId,
}: PaneState & {
  onBack?: () => void
  onOpenContact?: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const threadReadHandlers = useThreadReadTracking(activeConversation)
  const activeListConversation = useChatStore((state) =>
    activeConversation
      ? state.conversations.find(
          (conversation) => conversation.id === activeConversation.id,
        )
      : undefined,
  )
  // While another responder owns the WhatsApp thread the bot is suppressed,
  // so "Bot is active" would be misleading.
  const isThreadOnStandby =
    useThreadControl(activeListConversation)?.state === "standby"
  useRerenderAtBotResume(activeConversation)

  return (
    <>
      {isResolvingConversation && (
        <Loader2Icon className="mx-auto my-4 animate-spin" />
      )}
      {activeConversation && (
        <div
          className="flex h-full min-h-0 w-full flex-col"
          {...threadReadHandlers}
        >
          <MessageHead onBack={onBack} onOpenContact={onOpenContact} />
          {isConversationActive(activeConversation) && !isThreadOnStandby && (
            <DisableBotPopover
              conversation={activeConversation}
              workspaceId={workspaceId}
            />
          )}
          <MessageList />
          <MessageInput />
        </div>
      )}
      {shouldShowEmptyState && (
        <PaneEmptyState
          description={t("messages.selectConversationDescription")}
          icon={
            <MessagesSquareIcon
              aria-hidden="true"
              className="size-7 text-muted-foreground"
            />
          }
          title={t("messages.selectConversationTitle")}
        />
      )}
    </>
  )
}

export function ContactDetailPane({
  activeConversation,
  canOpenBroadcasts = false,
  canViewEmailAndPhone,
  isResolvingConversation,
  shouldShowEmptyState,
  workspaceId,
}: PaneState & {
  canOpenBroadcasts?: boolean
  /** From the server's permission check; the panel hides the email and phone rows without it. */
  canViewEmailAndPhone: boolean
  workspaceId: string
}) {
  const t = useTranslations()

  return (
    <>
      {isResolvingConversation && (
        <Loader2Icon className="mx-auto my-4 animate-spin" />
      )}
      {activeConversation && (
        <ContactInboxPanel
          activeConversationId={activeConversation.id}
          canOpenBroadcasts={canOpenBroadcasts}
          canViewEmailAndPhone={canViewEmailAndPhone}
          workspaceId={workspaceId}
        />
      )}
      {shouldShowEmptyState && (
        <PaneEmptyState
          description={t("messages.selectConversationContactDescription")}
          icon={
            <UserRoundIcon
              aria-hidden="true"
              className="size-7 text-muted-foreground"
            />
          }
          title={t("messages.selectConversationContactTitle")}
        />
      )}
    </>
  )
}
