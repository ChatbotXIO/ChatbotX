"use client"

import type { ChannelType } from "@chatbotx.io/database/partials"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { PROVIDER_LABELS } from "@/features/social-accounts/lib/connections"
import { useTimeDisplayFormat } from "@/features/workspaces/provider/workspace-display-settings-provider"
import { useWorkspaceId } from "@/hooks/routing"
import { INBOX_ICON_CONFIG } from "../../inboxes/components/inbox-icon"
import { InboxPageAvatar } from "../../inboxes/components/inbox-page-avatar"
import { useInboxAvatars } from "../../inboxes/hooks/use-inbox-avatars"
import type { InboxAvatarResource } from "../../inboxes/schema/action"
import type { ListConversationItemResource } from "../schema/resource"
import {
  InboxFilterButton,
  useInboxFilterShortcut,
} from "./inbox-filter-shortcut"

type ContactInbox = ListConversationItemResource["contactInboxes"][number]

/** Pages shown with their name on a wide header; the rest fold into "+N". */
const MAX_VISIBLE_PAGES = 3

// Same shape as the "joined the conversation" time above it ("14:31
// 27/11/2026" in vi); next-intl applies the member's own time zone.
const LAST_MESSAGE_TIME_FORMAT = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const

const lastMessageTime = (contactInbox: ContactInbox): number =>
  contactInbox.lastMessageAt
    ? new Date(contactInbox.lastMessageAt).getTime()
    : 0

/**
 * The page of the latest message first (that is the page the conversation is
 * on now), then the others by their last message. `latestContactInboxId`
 * comes from the conversation's latest message, which the chat store keeps
 * current on every realtime message; `contactInboxes[].lastMessageAt` is only
 * as fresh as the conversation's last fetch.
 */
const sortByLastMessage = (
  contactInboxes: readonly ContactInbox[],
  latestContactInboxId: string | undefined,
): ContactInbox[] =>
  [...contactInboxes].sort((a, b) => {
    if (a.id === latestContactInboxId) {
      return -1
    }
    if (b.id === latestContactInboxId) {
      return 1
    }
    return lastMessageTime(b) - lastMessageTime(a)
  })

/** The latest of the given times, or null when there is none. */
const latestOf = (
  times: ReadonlyArray<Date | string | null | undefined>,
): Date | null => {
  const millis = times.flatMap((time) =>
    time ? [new Date(time).getTime()] : [],
  )
  return millis.length > 0 ? new Date(Math.max(...millis)) : null
}

const WEB_URL = /^https?:\/\//i

/** The page link is built by the server; still, only a web address opens. */
const isWebUrl = (url: string): boolean => WEB_URL.test(url)

type FilterByInbox = ReturnType<typeof useInboxFilterShortcut>["filterByInbox"]

/**
 * One page: its picture, its channel with the filter shortcut, and its name,
 * which opens the page on its network when it has a web URL. The chip itself
 * is not the link, so the filter button is never nested in an anchor.
 */
function PageChip({
  contactInbox,
  onFilter,
  page,
}: {
  contactInbox: ContactInbox
  onFilter: FilterByInbox
  page: InboxAvatarResource | undefined
}) {
  const t = useTranslations()
  const channel = contactInbox.channel as ChannelType
  const { defaultLabelKey } =
    INBOX_ICON_CONFIG[channel] ?? INBOX_ICON_CONFIG.omnichannel
  const { name } = contactInbox.inbox
  const nameClass = "truncate font-medium text-xs"
  return (
    <span className="flex min-w-0 items-center gap-1.5 py-0.5 ps-0.5 pe-2.5">
      <InboxPageAvatar avatar={page?.avatar ?? null} channel={channel} />
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="flex min-w-0 items-center gap-0.5">
          <span className="truncate text-[0.6875rem] text-muted-foreground">
            {t(defaultLabelKey)}
          </span>
          <InboxFilterButton
            inboxName={name}
            onClick={() =>
              onFilter({ id: contactInbox.inboxId, name, channel })
            }
          />
        </span>
        {/* The page opens on its network; a channel without a page URL stays plain. */}
        {page?.profileUrl && isWebUrl(page.profileUrl) ? (
          <a
            aria-label={t("composer.openProfile", {
              name,
              network: PROVIDER_LABELS[page.provider],
            })}
            className={cn(
              nameClass,
              "rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
            )}
            href={page.profileUrl}
            rel="noopener noreferrer"
            target="_blank"
            title={name}
          >
            {name}
          </a>
        ) : (
          <span className={nameClass} title={name}>
            {name}
          </span>
        )}
      </span>
    </span>
  )
}

function MorePages({
  className,
  contactInboxes,
  avatarByInbox,
  onFilter,
}: {
  className?: string
  contactInboxes: readonly ContactInbox[]
  avatarByInbox: ReadonlyMap<string, InboxAvatarResource>
  onFilter: FilterByInbox
}) {
  const t = useTranslations("conversationPages")
  if (contactInboxes.length === 0) {
    return null
  }
  // A popover, not a tooltip: each folded page keeps its own filter shortcut
  // and link, which a hover-only tooltip could not offer.
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            className={cn(
              "shrink-0 rounded-full border border-dashed px-2.5 py-0.5 font-medium text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              className,
            )}
            type="button"
          />
        }
      >
        {t("morePages", { count: contactInboxes.length })}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-auto max-w-80 flex-col gap-1 overflow-y-auto p-1.5"
        side="bottom"
        // A contact on many pages: the list scrolls inside the viewport.
        style={{ maxHeight: "calc(var(--available-height) - 0.5rem)" }}
      >
        {contactInboxes.map((contactInbox) => (
          <PageChip
            contactInbox={contactInbox}
            key={contactInbox.id}
            onFilter={onFilter}
            page={avatarByInbox.get(contactInbox.inboxId)}
          />
        ))}
      </PopoverContent>
    </Popover>
  )
}

/**
 * The strip under the inbox conversation header: every page (inbox) the
 * contact talks to, the one with the latest message first,
 * then the time of the last message. On a narrow column only that first
 * page keeps its chip; the others fold into "+N".
 */
export function ConversationPageStrip({
  conversation,
}: {
  conversation: ListConversationItemResource
}) {
  const t = useTranslations("conversationPages")
  const { formatDateTime } = useTimeDisplayFormat()
  const workspaceId = useWorkspaceId()
  const latestMessage = conversation.messages?.[0]
  const pages = useMemo(
    () =>
      sortByLastMessage(
        conversation.contactInboxes ?? [],
        latestMessage?.contactInboxId,
      ),
    [conversation.contactInboxes, latestMessage?.contactInboxId],
  )
  const inboxIds = useMemo(() => pages.map((page) => page.inboxId), [pages])
  const avatarByInbox = useInboxAvatars(workspaceId, inboxIds)
  const { filterByInbox, confirmDialog } = useInboxFilterShortcut()

  const [current] = pages
  if (!current) {
    return null
  }
  // The latest message is updated live; the contact inbox times cover a
  // conversation whose latest message is not loaded.
  const lastMessageAt = latestOf([
    latestMessage?.createdAt,
    ...pages.map((page) => page.lastMessageAt),
  ])
  const shownWide = pages.slice(0, MAX_VISIBLE_PAGES)

  return (
    // Same surface as the header above it: only a hairline separates them,
    // so the header, strip and the banner below do not stack three greys.
    <div className="@container/page-strip flex min-w-0 items-center gap-3 border-border/60 border-t ps-2.5 pe-4 pt-1 pb-1.5">
      <section
        aria-label={t("label")}
        className="flex min-w-0 items-center gap-1 overflow-hidden"
      >
        {shownWide.map((page, index) => (
          <span
            // Every page takes the room it needs and truncates only when the
            // strip runs out of it.
            className={cn(
              "flex min-w-0",
              index > 0 && "@max-lg/page-strip:hidden",
            )}
            key={page.id}
          >
            <PageChip
              contactInbox={page}
              onFilter={filterByInbox}
              page={avatarByInbox.get(page.inboxId)}
            />
          </span>
        ))}
        <MorePages
          avatarByInbox={avatarByInbox}
          className="@lg/page-strip:hidden"
          contactInboxes={pages.slice(1)}
          onFilter={filterByInbox}
        />
        <MorePages
          avatarByInbox={avatarByInbox}
          className="@max-lg/page-strip:hidden"
          contactInboxes={pages.slice(MAX_VISIBLE_PAGES)}
          onFilter={filterByInbox}
        />
      </section>
      {lastMessageAt && (
        <div className="ms-auto flex shrink-0 flex-col items-end text-end leading-tight">
          <span className="@max-lg/page-strip:hidden text-[0.6875rem] text-muted-foreground">
            {t("lastMessage")}
          </span>
          <time className="text-xs" dateTime={lastMessageAt.toISOString()}>
            {formatDateTime(lastMessageAt, LAST_MESSAGE_TIME_FORMAT)}
          </time>
        </div>
      )}
      {confirmDialog}
    </div>
  )
}
