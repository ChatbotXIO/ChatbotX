"use client"

import type { ChannelType } from "@chatbotx.io/database/partials"
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@chatbotx.io/ui/components/ui/avatar"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  type LucideIcon,
  MailIcon,
  MessageCircleIcon,
  MessageSquareTextIcon,
  PhoneIcon,
  PhoneIncomingIcon,
  PhoneMissedIcon,
  PhoneOffIcon,
  PhoneOutgoingIcon,
  UsersRoundIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { contactDisplayName } from "@/features/contacts/lib/contact-display-name"
import { hasRealContactEmail } from "@/features/contacts/lib/has-real-contact-email"
import {
  outcomes,
  priorities,
} from "@/features/conversation-intelligence/lib/labels"
import { useUserAvatarUrl } from "@/lib/auth/avatar"
import { useChatStore } from "../chat/store/chat-store-provider"
import { useAvatarUrl } from "../contacts/utils"
import { InboxIcon } from "../inboxes/components/inbox-icon"
import { useWhatsappVoipCallStore } from "../integration-whatsapp/calling/voip/voip-call-store"
import { useOptionalWhatsappVoipCallContext } from "../integration-whatsapp/calling/voip/whatsapp-voip-call-context"
import { useTenantSettings } from "../tenant/tenant-settings-provider"
import { ConversationLanguageBadge } from "../translation/components/conversation-language-badge"
import { ConversationParticipantStack } from "./components/conversation-participant-stack"
import { ConversationTagPreview } from "./components/conversation-tag-preview"
import { LastActivityAgo } from "./components/last-activity-ago"
import { ReviewRowLabel } from "./components/review-row-label"
import { SlaPill } from "./components/sla-pill"
import { ThreadControlPill } from "./components/thread-control-pill"
import { FollowUpFlagIcon } from "./follow-up-flag-icon"
import { useMarkConversationRead } from "./hooks/use-mark-conversation-read"
import { isConversationUnread } from "./lib/is-conversation-unread"
import { ROW_PILL_CLASS } from "./lib/tag-preview"
import {
  type CallPreviewKind,
  resolveCallPreviewKind,
  resolveLastMessagePreview,
} from "./queries/resolve-last-message-preview"
import type { ListConversationItemResource } from "./schema/resource"
import {
  adBadgeLabelKey,
  googleAdsBadgeLabelKey,
  selectAdBadge,
  selectGoogleAdsBadge,
  selectTiktokAdBadge,
} from "./utils/ad-badge"

// Icon shown next to a call preview snippet. Mirrors whatsapp-call-card.tsx's
// icon choices so the preview and the card agree per call outcome.
const CALL_PREVIEW_ICON_BY_KIND: Record<CallPreviewKind, typeof PhoneIcon> = {
  completedInbound: PhoneIncomingIcon,
  completedOutbound: PhoneOutgoingIcon,
  missedVoiceCall: PhoneMissedIcon,
  unansweredVoiceCall: PhoneOffIcon,
  declinedVoiceCall: PhoneOffIcon,
  canceledVoiceCall: PhoneOffIcon,
}

type ConversationItemProps = {
  assigneeOptionNameByValue: ReadonlyMap<string, string>
  conversation: ListConversationItemResource
  /** Whether the member may see contacts' email and phone: without it the row shows no such icons. */
  canViewEmailAndPhone: boolean
  onSelect: () => void
}

/** A small icon that says the contact left this detail; the value shows on hover. */
const ContactInfoIcon = ({
  icon: Icon,
  label,
  value,
  className,
}: {
  icon: LucideIcon
  label: string
  value: string
  className?: string
}) => (
  <Tooltip>
    <TooltipTrigger
      render={
        // The trigger wraps the icon in a <span> (see the comment on the type icon below).
        <span aria-label={label} role="img">
          <Icon className={cn("size-3.5 shrink-0", className)} />
        </span>
      }
    />
    <TooltipContent align="center" side="top">
      {value}
    </TooltipContent>
  </Tooltip>
)

const assignedIcon = (
  conversation: ListConversationItemResource,
  assignedAvatarUrl: string | undefined,
  assignedUserOptionName: string | null,
  assignedInboxTeamOptionName: string | null,
  t: ReturnType<typeof useTranslations>,
) => {
  if (conversation.assignedUserId) {
    const assignedUserName =
      conversation.assignedUser?.name ||
      conversation.assignedUser?.email ||
      assignedUserOptionName ||
      t("assignAdmin.user")

    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Avatar className="size-4">
              <AvatarImage src={assignedAvatarUrl ?? ""} />

              <AvatarFallback className="text-[0.5rem]">
                {assignedUserName.slice(0, 2)}
              </AvatarFallback>
            </Avatar>
          }
        />
        <TooltipContent align="center" side="bottom">
          {t("assignAdmin.assignedTo", { name: assignedUserName })}
        </TooltipContent>
      </Tooltip>
    )
  }
  if (conversation.assignedInboxTeamId) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <div className="overflow-hidden rounded-full border border-zinc-600 bg-secondary">
              <UsersRoundIcon size={16} strokeWidth={1} />
            </div>
          }
        />
        <TooltipContent align="center" side="bottom">
          {t("assignAdmin.assignedTo", {
            name:
              conversation.assignedInboxTeam?.name ??
              assignedInboxTeamOptionName ??
              t("fields.team.label"),
          })}
        </TooltipContent>
      </Tooltip>
    )
  }
  return
}

// Violet palette for the "Ads" pill. Applied as an inline style (not Tailwind
// classes) because the pill renders through base-ui's `TooltipTrigger
// render={...}`, which does not reliably forward utility classNames to the
// underlying element — inline style always lands.
const AD_BADGE_STYLE = {
  backgroundColor: "#ede9fe",
  borderColor: "#ddd6fe",
  color: "#6d28d9",
} as const

// Compact violet "Ads" pill shown on the conversation row's bottom line when
// the contact arrived from a Meta ad. The ad title (when present) is surfaced
// in a tooltip. Channel-specific label (CTWA/CTM/CTID) is resolved by the caller.
function AdBadgePill({
  label,
  adTitle,
}: {
  label: string
  adTitle: string | null
}) {
  const pill = (
    <Badge
      className={`${ROW_PILL_CLASS} shrink-0`}
      style={AD_BADGE_STYLE}
      variant="outline"
    >
      {label}
    </Badge>
  )

  if (!adTitle) {
    return pill
  }

  return (
    <Tooltip>
      <TooltipTrigger render={pill} />
      <TooltipContent align="center" side="top">
        {adTitle}
      </TooltipContent>
    </Tooltip>
  )
}

export default function ConversationItem({
  assigneeOptionNameByValue,
  canViewEmailAndPhone,
  conversation,
  onSelect,
}: ConversationItemProps) {
  const t = useTranslations()
  const intelligence = useTranslations("conversationIntelligence")
  const activeConversationId = useChatStore(
    (state) => state.activeConversationId,
  )
  const clearManuallyUnread = useChatStore((state) => state.clearManuallyUnread)
  const isActive = conversation.id === activeConversationId
  // Narrowed to the matching call's id (not a boolean) so Answer/Reject can
  // target the right offer, while still only re-rendering this row when its
  // own match appears or disappears.
  const ringingCallId = useWhatsappVoipCallStore(
    (state) =>
      state.ringingCalls.find(
        (ringing) => ringing.conversationId === conversation.id,
      )?.whatsappCallId,
  )
  const isRinging = ringingCallId !== undefined
  // null when calling is disabled for this workspace/member (the provider is
  // not mounted) — the ringing overlay never renders in that case, since
  // ringingCallId would never be set either.
  const voipCallContext = useOptionalWhatsappVoipCallContext()
  const isComment = conversation.messages?.[0]?.type === "comment"
  const contactPhone = conversation.contact?.phoneNumber || null
  const storedEmail = conversation.contact?.email
  const contactEmail = hasRealContactEmail(storedEmail) ? storedEmail : null
  const avatarUrl = useAvatarUrl(conversation.contact)
  const assignedAvatarUrl = useUserAvatarUrl(conversation.assignedUser?.image)
  const assignedUserOptionName =
    assigneeOptionNameByValue.get(`u_${conversation.assignedUserId}`) ?? null
  const assignedInboxTeamOptionName =
    assigneeOptionNameByValue.get(`t_${conversation.assignedInboxTeamId}`) ??
    null
  const { name: brand } = useTenantSettings()
  const previewText = resolveLastMessagePreview(
    conversation.messages?.[0],
    t,
    brand,
  )
  const callPreviewKind = resolveCallPreviewKind(conversation.messages?.[0])
  const CallPreviewIcon = callPreviewKind
    ? CALL_PREVIEW_ICON_BY_KIND[callPreviewKind]
    : undefined
  const isUnread = isConversationUnread(conversation)
  // Show one "Ads" badge if ANY of this conversation's contactInboxes came
  // from a Meta ad (WhatsApp CTWA or Messenger/Instagram CTM/CTID) — mirrors
  // WATI's "CTWA" tag. `adReferral` is computed server-side per contactInbox
  // (see `resolveAdReferral`); `selectAdBadge` picks the first non-empty
  // adTitle for the tooltip independently of which inbox triggered the badge.
  const adBadge = selectAdBadge(conversation.contactInboxes)
  // Google Ads click-to-message badge (gclid/gbraid on the contact inbox) —
  // a separate, Meta-independent pill; carries no click id, only the type.
  const googleAdsBadge = selectGoogleAdsBadge(
    conversation.contactInboxes?.map(({ channel, googleAdsClick }) => ({
      channel,
      googleAdsClick: googleAdsClick ?? null,
    })),
  )

  // TikTok Click-to-Message ad: its own pill, never the Meta one.
  const tiktokAdBadge = selectTiktokAdBadge(conversation.contactInboxes)

  // Name, else email, else phone: a contact a channel never named still reads as someone.
  const contactName = contactDisplayName(conversation.contact)

  const contactAvatar = useMemo(
    () => (
      <Avatar
        className={cn("h-12 w-12", isUnread && "border-2 border-primary")}
      >
        <AvatarImage
          alt={contactName ?? ""}
          className="object-cover"
          src={avatarUrl}
        />
        <AvatarFallback className="bg-gray-300 dark:bg-zinc-100 dark:text-zinc-800">
          {contactName?.slice(0, 2)}
        </AvatarFallback>
      </Avatar>
    ),
    [contactName, avatarUrl, isUnread],
  )

  // Opening a conversation is read by the thread pane (`useThreadReadTracking`),
  // which is mounted on every layout; a row effect would miss the mobile
  // case, where selecting unmounts the list before the row could react.
  const markConversationRead = useMarkConversationRead()

  return (
    <div className="relative w-full">
      <Button
        className={cn(
          "h-auto w-full justify-center px-3 py-2 font-normal hover:bg-zinc-200 hover:text-foreground dark:hover:bg-muted",
          isActive ? "bg-zinc-200 dark:bg-muted!" : "",
        )}
        onClick={() => {
          onSelect()
          // Clicking the already-open row is a deliberate (re)open: it ends
          // an explicit "mark as unread" and reads the thread.
          if (isActive) {
            clearManuallyUnread(conversation.id)
            markConversationRead(conversation)
          }
        }}
        type="button"
        variant={isActive ? "secondary" : "ghost"}
      >
        <div className="relative">
          {contactAvatar}
          <div className="absolute start-0 bottom-0 transform">
            {assignedIcon(
              conversation,
              assignedAvatarUrl,
              assignedUserOptionName,
              assignedInboxTeamOptionName,
              t,
            )}
          </div>
          <div className="absolute end-0 bottom-0 transform">
            {conversation.contactInboxes?.map((contactInbox) => (
              <Tooltip key={contactInbox.id}>
                <TooltipTrigger
                  render={
                    <span>
                      <InboxIcon
                        channel={contactInbox.channel as ChannelType}
                        showLabel={false}
                        size="small"
                      />
                    </span>
                  }
                />
                <TooltipContent align="center" side="right">
                  {contactInbox.inbox.name}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
          {conversation.followed && (
            // An opaque, theme-aware backing: the flag overlays the avatar (an image or a grey fallback), so its
            // outline is measured against the page surface, where it reaches 3:1, never against the avatar.
            <div className="absolute end-0 top-0 flex rounded-full bg-background p-0.5">
              <FollowUpFlagIcon className="size-3.5" />
            </div>
          )}
        </div>

        <div className="flex-1 overflow-hidden">
          <div className="flex items-center justify-between gap-1">
            <span
              className={cn(
                "truncate text-start",
                isUnread
                  ? "font-semibold text-foreground"
                  : "font-medium text-muted-foreground",
              )}
            >
              {contactName}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <span>
                    {isComment ? (
                      <MessageSquareTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <MessageCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                  </span>
                }
              />
              <TooltipContent align="center" side="top">
                {isComment
                  ? t("fields.comment.label")
                  : t("fields.directMessage.label")}
              </TooltipContent>
            </Tooltip>
          </div>
          <div
            className={cn(
              "flex w-full items-center gap-1 truncate text-start text-xs",
              isUnread ? "font-semibold" : "text-gray-500",
            )}
          >
            {CallPreviewIcon && (
              <CallPreviewIcon aria-hidden className="size-3 shrink-0" />
            )}
            <span className="truncate">{previewText}</span>
          </div>
          <div className="flex items-center justify-between gap-1 text-xs">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
              {adBadge && (
                <AdBadgePill
                  adTitle={adBadge.adTitle}
                  label={t(adBadgeLabelKey(adBadge.channel))}
                />
              )}
              {googleAdsBadge && (
                <AdBadgePill
                  adTitle={null}
                  label={t(googleAdsBadgeLabelKey(googleAdsBadge.channel))}
                />
              )}
              {tiktokAdBadge && (
                <AdBadgePill
                  adTitle={tiktokAdBadge.adTitle}
                  label={t("fields.adReferral.tiktokAds")}
                />
              )}
              <ReviewRowLabel review={conversation.review} />
              <ConversationLanguageBadge conversation={conversation} />
              <ThreadControlPill conversation={conversation} />
              {conversation.intelligence && (
                <>
                  <Badge className={ROW_PILL_CLASS} variant="secondary">
                    {intelligence(outcomes[conversation.intelligence.outcome])}
                  </Badge>
                  <Badge className={ROW_PILL_CLASS} variant="outline">
                    {intelligence(
                      priorities[conversation.intelligence.priority],
                    )}
                  </Badge>
                  {conversation.intelligence.stale && (
                    <Badge
                      className={ROW_PILL_CLASS}
                      title={t("conversationIntelligence.stale")}
                      variant="outline"
                    >
                      {t("conversationIntelligence.outdated")}
                    </Badge>
                  )}
                </>
              )}
              <SlaPill
                responseDueAt={conversation.responseDueAt}
                responseSlaBreachingAt={conversation.responseSlaBreachingAt}
              />
              {conversation.contact ? (
                <ConversationTagPreview contact={conversation.contact} />
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {canViewEmailAndPhone && contactPhone ? (
                <ContactInfoIcon
                  className="text-green-600"
                  icon={PhoneIcon}
                  label={t("fields.phoneNumber.label")}
                  value={contactPhone}
                />
              ) : null}
              {canViewEmailAndPhone && contactEmail ? (
                <ContactInfoIcon
                  className="text-muted-foreground"
                  icon={MailIcon}
                  label={t("fields.email.label")}
                  value={contactEmail}
                />
              ) : null}
              <ConversationParticipantStack
                participants={conversation.recentParticipants}
              />
              <span className="text-neutral-400" suppressHydrationWarning>
                {conversation.lastActivityAt ? (
                  <LastActivityAgo at={conversation.lastActivityAt} />
                ) : (
                  " "
                )}
              </span>
            </div>
          </div>
        </div>
      </Button>
      {isRinging && voipCallContext && (
        // Overlay sibling of the row <Button>, never a descendant — a <button>
        // nested inside another <button> is invalid DOM and trips hydration.
        // Mirrors the avatar's absolute overlay pattern above, anchored to the
        // row's end edge instead.
        <div className="absolute inset-y-0 end-3 z-10 flex items-center gap-1.5">
          <Badge className="animate-pulse" variant="destructive">
            {t("whatsapp.calls.ringingBadge")}
          </Badge>
          <Button
            aria-label={t("whatsapp.calls.reject")}
            className="size-7 rounded-full bg-red-600 text-white hover:bg-red-700"
            onClick={(event) => {
              event.stopPropagation()
              if (ringingCallId) {
                voipCallContext.dismiss(ringingCallId)
              }
            }}
            size="icon"
            type="button"
          >
            <PhoneOffIcon className="size-3.5" />
          </Button>
          <Button
            aria-label={t("whatsapp.calls.answer")}
            className="size-7 rounded-full bg-green-600 text-white hover:bg-green-700"
            onClick={(event) => {
              event.stopPropagation()
              if (ringingCallId) {
                voipCallContext.answer(ringingCallId)
              }
            }}
            size="icon"
            type="button"
          >
            <PhoneIcon className="size-3.5" />
          </Button>
        </div>
      )}
    </div>
  )
}
