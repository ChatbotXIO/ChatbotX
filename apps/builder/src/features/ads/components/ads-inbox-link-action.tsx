"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import Link from "next/link"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"

/**
 * A header link: one link for the channel or the one selected inbox, a dropdown
 * with one item per inbox when several are selected (each link acts on one
 * inbox, never more than the selection).
 */
export function InboxLinkAction({
  hrefFor,
  inboxes,
  label,
}: {
  hrefFor: (integrationId?: string) => string
  inboxes: readonly AdsInboxOption[]
  label: React.ReactNode
}) {
  if (inboxes.length > 1) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" variant="outline" />}
        >
          {label}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {inboxes.map((inbox) => (
            <DropdownMenuItem
              key={inbox.id}
              render={<Link href={hrefFor(inbox.integrationId)} />}
            >
              {inbox.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return (
    <Link
      className={buttonVariants({ variant: "outline" })}
      href={hrefFor(inboxes[0]?.integrationId)}
    >
      {label}
    </Link>
  )
}
