"use client"

import type { ChannelType } from "@chatbotx.io/database/partials"
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@chatbotx.io/ui/components/ui/avatar"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { InboxIcon } from "./inbox-icon"

/**
 * The page picture, as the Posts pickers show it, with the channel's brand
 * mark in the corner like the conversation list. A channel without a page
 * picture (WhatsApp, Telegram, Zalo…) shows its brand mark instead. It is
 * hidden from screen readers: every caller names the page and its channel in
 * text next to it.
 */
export function InboxPageAvatar({
  avatar,
  channel,
  className,
  hasChannelMark = true,
}: {
  avatar: string | null
  channel: ChannelType
  /** The picture's size (`h-*` and `w-*`) and spacing; 24 px by default. */
  className?: string
  /** The brand mark in the corner; leave it out where the picture is icon-sized. */
  hasChannelMark?: boolean
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("relative inline-flex h-6 w-6 shrink-0", className)}
    >
      <Avatar className="size-full">
        {avatar ? <AvatarImage alt="" src={avatar} /> : null}
        <AvatarFallback className="bg-muted">
          <InboxIcon channel={channel} showLabel={false} size="small" />
        </AvatarFallback>
      </Avatar>
      {hasChannelMark && (
        <span className="absolute -end-0.5 -bottom-0.5 rounded-full bg-background p-px">
          <InboxIcon
            channel={channel}
            iconClassName="size-2.5"
            showLabel={false}
            size="small"
          />
        </span>
      )}
    </span>
  )
}
