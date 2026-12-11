import { getChannelFlowPolicy, stepSupport } from "@chatbotx.io/flow-config"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { WorkflowIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactElement, ReactNode } from "react"
import { SelectFlowDialog } from "@/features/flows/components/select-flow-dialog"
import SavedReplyManage from "@/features/saved-replies/saved-reply-manage"
import type { SavedReplyResource } from "@/features/saved-replies/schema/resource"
import { CreateAppointmentDialogTrigger } from "./create-appointment-trigger"
import EmojiPicker from "./emoji-picker"
import { SendChannelPostDialogTrigger } from "./send-channel-post-trigger"
import { SendProductsDialogTrigger } from "./send-products-trigger"

type InputMenuProps = {
  setContent: (text: string, insert?: boolean) => void
  /** Fills the composer with a saved reply's text and images. */
  onSelectSavedReply: (savedReply: SavedReplyResource) => void
  /** The inbox the composer sends through; decides which tools it offers. */
  contactInbox?: { channel: string; inboxId: string }
  /** The conversation's `sourceId`: a comment or review thread gets none of the direct-chat tools below, and a review thread no saved replies. */
  sourceId?: string | null
  /** The Meta CAPI signal button, built by the composer; hidden on a comment thread. */
  manualCapiSignal?: ReactNode
  bypassThreadControlLock?: boolean
}

/**
 * The composer's "Send flow" dialog around any trigger. Shared by the message
 * toolbar and the conversation-routing locked composer, so an agent whose
 * replies are paused can still send a flow (e.g. one holding a template).
 */
export const SendFlowDialogTrigger = ({
  children,
  templateStartType,
}: {
  children: ReactElement
  /** Adds a "Template" tab of template-first flows (see `SelectFlowDialog`). */
  templateStartType?: string
}) => {
  const t = useTranslations()
  return (
    <SelectFlowDialog
      submitText={t("actions.send")}
      templateStartType={templateStartType}
      title={t("actions.sendFlow")}
    >
      {children}
    </SelectFlowDialog>
  )
}

/**
 * Deliberately carries no call control. Requesting call permission is a step of
 * the call flow, so it belongs to the gated controls (`WhatsappVoipCallButton`
 * in the conversation head, `ContactPanelCallEntry` in the contact panel) that
 * resolve outbound call mode first. A copy here would render for every WhatsApp
 * conversation with none of those gates applied.
 */
export const InputMenu = ({
  setContent,
  onSelectSavedReply,
  contactInbox,
  sourceId,
  manualCapiSignal,
  bypassThreadControlLock,
}: InputMenuProps) => {
  // From the conversation's kind, not from the post fetch: the post can be
  // loading or fail to load and the thread is still a comment thread. A review
  // thread is a public thread too: a flow, a product, a post or a booking link
  // cannot be sent into it.
  const kind = conversationKindOfSource(sourceId)
  const isPublicThread = kind !== "direct"
  const channel = channelTypes.safeParse(contactInbox?.channel)
  // The channel's own policy says whether it has product messages, so a new
  // channel gets the button by declaring them, not by being named here.
  const canSendProducts =
    channel.success &&
    Boolean(getChannelFlowPolicy(channel.data)?.productMessages)
  // Same for posts: the channel's policy says whether it can send one.
  const canSendChannelPost =
    channel.success &&
    Boolean(getChannelFlowPolicy(channel.data)?.channelPostShare)
  // The booking link travels in a URL button, not in the text: a channel that
  // cannot send text with buttons would deliver the prompt without the link,
  // unless it declares that it writes such links into the text instead.
  const channelPolicy = channel.success
    ? getChannelFlowPolicy(channel.data)
    : undefined
  const canSendBookingLink =
    channelPolicy?.steps.sendText === stepSupport.full ||
    Boolean(channelPolicy?.linkButtonsInText)

  return (
    <>
      {!isPublicThread && (
        <SendFlowDialogTrigger>
          <Button type="button" variant="ghost">
            <WorkflowIcon size={20} />
          </Button>
        </SendFlowDialogTrigger>
      )}
      {!isPublicThread && manualCapiSignal}
      {!isPublicThread &&
        canSendProducts &&
        channel.success &&
        contactInbox && (
          <SendProductsDialogTrigger
            bypassThreadControlLock={bypassThreadControlLock}
            channel={channel.data}
            inboxId={contactInbox.inboxId}
          />
        )}
      {!isPublicThread && canSendChannelPost && contactInbox && (
        <SendChannelPostDialogTrigger
          bypassThreadControlLock={bypassThreadControlLock}
          inboxId={contactInbox.inboxId}
        />
      )}
      {!isPublicThread && canSendBookingLink && contactInbox && (
        <CreateAppointmentDialogTrigger
          bypassThreadControlLock={bypassThreadControlLock}
          inboxId={contactInbox.inboxId}
        />
      )}
      <EmojiPicker onSelectEmoji={(emoji) => setContent(emoji, true)} />
      {kind !== "review" && <SavedReplyManage onSelect={onSelectSavedReply} />}
    </>
  )
}
