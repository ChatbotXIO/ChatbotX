"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { PlugZapIcon } from "lucide-react"
import Link from "next/link"
import { useState } from "react"
import { AddInstagramDialog } from "@/features/integration-instagram/components/add-instagram-dialog"
import { INBOX_CONNECT_FLOWS, inboxConnectHref } from "../lib/connections"

type Variant = "default" | "outline"

/**
 * Starts the network's existing connect flow for an inbox: the channel create
 * page for Facebook, Threads and TikTok (the address TikTok's channel settings
 * use too), the Instagram login dialog for Instagram. The same button
 * connects a first inbox, adds another or reconnects one that is off: the
 * flow keeps an inbox it already knows instead of making a second one.
 */
export const ConnectFlowButton = ({
  ariaLabel,
  label,
  provider,
  variant,
  workspaceId,
}: {
  ariaLabel?: string
  label: string
  provider: SocialProvider
  variant: Variant
  workspaceId: string
}) => {
  const flow = INBOX_CONNECT_FLOWS[provider]
  const [isDialogOpen, setIsDialogOpen] = useState(false)

  if (flow.kind === "href") {
    return (
      <Link
        aria-label={ariaLabel}
        className={buttonVariants({ size: "sm", variant })}
        href={inboxConnectHref(provider, workspaceId)}
      >
        <PlugZapIcon />
        {label}
      </Link>
    )
  }
  return (
    <>
      <Button
        aria-label={ariaLabel}
        onClick={() => setIsDialogOpen(true)}
        size="sm"
        type="button"
        variant={variant}
      >
        <PlugZapIcon />
        {label}
      </Button>
      {isDialogOpen ? (
        <AddInstagramDialog
          onOpenChange={setIsDialogOpen}
          open={isDialogOpen}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}
