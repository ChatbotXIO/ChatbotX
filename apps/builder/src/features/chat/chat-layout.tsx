"use client"

import type { ConversationAttributes } from "@chatbotx.io/database/partials"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@chatbotx.io/ui/components/ui/resizable"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { useIsMobileState } from "@chatbotx.io/ui/hooks/use-mobile"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { DraftLeaveGuard } from "@/features/messages/components/draft-leave-guard"
import { SendQueueRunner } from "@/features/messages/components/send-queue-runner"
import {
  CanFilterByContactInfoProvider,
  HasStoreProvider,
} from "../conversations/hooks/use-conversation-filter-url"
import { useConversationIdParam } from "../conversations/hooks/use-conversation-id-param"
import type { ConversationResource } from "../conversations/schema/resource"
import { useCallPlaybackStore } from "../messages/store/call-playback-store"
import {
  ContactDetailPane,
  ConversationListPane,
  MessageThreadPane,
  type PaneState,
} from "./chat-panes"
import { ChatRealtime } from "./chat-realtime"
import { useChatStore } from "./store/chat-store-provider"

type ChatLayoutProps = {
  canViewEmailAndPhone?: boolean
  /** Whether the member may open the Broadcasts section, so a contact's broadcast names can link there. */
  canOpenBroadcasts?: boolean
  /** Whether the workspace sells anything; the order filters are offered only then. */
  hasStore?: boolean
  workspaceId: string
  layout?: [number, number, number]
}

export const ChatLayout = (props: ChatLayoutProps) => {
  const t = useTranslations()
  const {
    canViewEmailAndPhone = true,
    canOpenBroadcasts = false,
    hasStore = false,
    workspaceId,
    layout = [25, 50, 25],
  } = props

  const {
    conversations,
    isFirstLoadConversation,
    isLoadingConversation,
    isBootstrappingUrlConversation,
    activeConversationId,
    setActiveConversationId,
  } = useChatStore((state) => state)

  const [activeConversation, setActiveConversation] =
    useState<ConversationResource | null>(null)
  // The mobile contact sheet is bound to the conversation it was opened for:
  // selecting a different thread closes it, while realtime `conversations`
  // churn can never close it.
  const [contactSheetConversationId, setContactSheetConversationId] = useState<
    string | null
  >(null)
  if (
    contactSheetConversationId !== null &&
    contactSheetConversationId !== activeConversationId
  ) {
    // Reset during render (not in an effect) so returning to the original
    // thread later does not reopen a sheet the user never reopened.
    setContactSheetConversationId(null)
  }
  const isContactSheetOpen =
    contactSheetConversationId !== null &&
    contactSheetConversationId === activeConversationId
  const conversationIdParam = useConversationIdParam()

  // The shared call-recording `<audio>` element (`callPlaybackStore`) is a
  // module singleton with no lifecycle of its own — nothing else stops it
  // when the inbox unmounts or the route changes, so a playing recording
  // would otherwise keep audible after the user navigates away entirely.
  useEffect(
    () => () => {
      useCallPlaybackStore.getState().reset()
    },
    [],
  )

  // The inbox mounts three heavy, self-fetching panes. Choosing the layout in
  // CSS would mount all of them in both arrangements, so the choice is made in
  // JS — and rendering waits for the first measurement rather than guessing
  // desktop and remounting everything a frame later.
  const isMobile = useIsMobileState()

  const isResolvingConversation =
    (isFirstLoadConversation && isLoadingConversation) ||
    isBootstrappingUrlConversation
  const shouldShowEmptyState = !(
    activeConversation ||
    isFirstLoadConversation ||
    isBootstrappingUrlConversation
  )

  useEffect(() => {
    const selectedConversation = conversations.find(
      (c) => c.id === activeConversationId,
    )
    if (selectedConversation) {
      setActiveConversation({
        ...selectedConversation,
        additionalAttributes:
          selectedConversation.additionalAttributes as ConversationAttributes,
      })
    } else {
      setActiveConversation(null)
    }
  }, [activeConversationId, conversations])

  const paneState: PaneState = {
    activeConversation,
    isResolvingConversation,
    shouldShowEmptyState,
  }

  return (
    <CanFilterByContactInfoProvider value={canViewEmailAndPhone}>
      <HasStoreProvider value={hasStore}>
        {/*
        Kept outside the panes: on mobile the message pane unmounts whenever the
        user goes back to the list, and the realtime socket must not go with it.
      */}
        <ChatRealtime />
        <SendQueueRunner />
        <DraftLeaveGuard workspaceId={workspaceId} />
        {/*
        The VoIP provider (single `useWhatsappVoipCall` peer/hook instance),
        the call panel and `WhatsappCallInfoSheet` now
        mount once at the workspace layout level, gated by
        `callingEnabled`/`callHistoryEnabled` — see
        `components/workspace-realtime-shell.tsx`. Every consumer here
        (`ConversationListPane`'s rows render their own Answer/Reject
        buttons) still reaches the same context because this pane tree is
        rendered inside that shell's `{children}`.
      */}
        {isMobile === undefined && (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <Loader2Icon className="animate-spin" />
          </div>
        )}
        {isMobile === true && (
          // Fills the height `FullBleed` derives from the shell rather than
          // naming a viewport unit of its own — see the desktop group below.
          <div className="flex min-h-0 flex-1 flex-col">
            {activeConversationId ? (
              <MessageThreadPane
                {...paneState}
                onBack={() => {
                  if (setActiveConversationId(null)) {
                    conversationIdParam.clear()
                  }
                }}
                onOpenContact={() =>
                  setContactSheetConversationId(activeConversationId ?? null)
                }
                workspaceId={workspaceId}
              />
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                <ConversationListPane
                  canViewEmailAndPhone={canViewEmailAndPhone}
                  hasStore={hasStore}
                  workspaceId={workspaceId}
                />
              </div>
            )}

            <Sheet
              onOpenChange={(open) =>
                setContactSheetConversationId(
                  open ? (activeConversationId ?? null) : null,
                )
              }
              open={isContactSheetOpen}
            >
              <SheetContent
                className="w-[85vw] overflow-y-auto px-4 py-3 sm:max-w-sm"
                side="right"
              >
                <SheetHeader className="sr-only">
                  <SheetTitle>{t("fields.contact.label")}</SheetTitle>
                  <SheetDescription>
                    {t("messages.selectConversationContactDescription")}
                  </SheetDescription>
                </SheetHeader>
                <ContactDetailPane
                  {...paneState}
                  canOpenBroadcasts={canOpenBroadcasts}
                  canViewEmailAndPhone={canViewEmailAndPhone}
                  workspaceId={workspaceId}
                />
              </SheetContent>
            </Sheet>
          </div>
        )}
        {isMobile === false && (
          // Height comes from `flex-1`, never a `height` class: `PanelGroup`
          // hard-codes an inline `height: 100%`, which beats any stylesheet rule,
          // so `h-[100dvh]`/`h-full` here are silently dead and the group
          // collapses to its panes' content height — a short inbox with dead
          // space under it on a tall viewport.
          <ResizablePanelGroup className="min-h-0 flex-1 items-stretch">
            {/* CONVERSATION LIST */}
            <ResizablePanel
              className="p-3"
              defaultSize={`${layout[0] ?? 25}%`}
              maxSize={"30%"}
              minSize={"20%"}
            >
              <ConversationListPane
                canViewEmailAndPhone={canViewEmailAndPhone}
                hasStore={hasStore}
                workspaceId={workspaceId}
              />
            </ResizablePanel>

            <ResizableHandle withHandle />

            {/* MESSAGE LIST */}
            <ResizablePanel
              className="pt-3"
              defaultSize={`${layout[1] ?? 50}%`}
            >
              <MessageThreadPane {...paneState} workspaceId={workspaceId} />
            </ResizablePanel>

            <ResizableHandle withHandle />

            {/* CONTACT DETAIL */}
            <ResizablePanel
              className="overflow-y-auto! h-full min-h-0 px-4 py-3"
              defaultSize={`${layout[2] ?? 25}%`}
              maxSize={"30%"}
              minSize={"20%"}
            >
              <ContactDetailPane
                {...paneState}
                canOpenBroadcasts={canOpenBroadcasts}
                canViewEmailAndPhone={canViewEmailAndPhone}
                workspaceId={workspaceId}
              />
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </HasStoreProvider>
    </CanFilterByContactInfoProvider>
  )
}
