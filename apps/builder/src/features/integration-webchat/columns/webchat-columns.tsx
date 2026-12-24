"use client"

import { DataTableColumnHeader } from "@chatbotx.io/ui/components/data-table/data-table-column-header"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import type { DataTableRowAction } from "@chatbotx.io/ui/types/data-table"
import type { ColumnDef } from "@tanstack/react-table"
import { format } from "date-fns"
import { CodeIcon, ExternalLinkIcon, MoreHorizontalIcon } from "lucide-react"
import Link from "next/link"
import type { useTranslations } from "next-intl"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import { LockBadge } from "@/features/templates/components/lock-badge"
import { UndeletableGuard } from "@/features/templates/components/lock-context"
import { EmbedCodeDialog } from "../dialogs/embed-code-dialog"
import type { IntegrationWebchatSettings } from "../schema/resource"

type WebchatColumnsProps = {
  setRowAction: (
    action: DataTableRowAction<IntegrationWebchatSettings> | null,
  ) => void
  t: ReturnType<typeof useTranslations>
}

export function getWebchatColumns({
  setRowAction,
  t,
}: WebchatColumnsProps): ColumnDef<IntegrationWebchatSettings>[] {
  return [
    {
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("fields.name.label")} />
      ),
      cell: ({ row }) => {
        const webchat = row.original
        return (
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <div className="flex max-w-75 items-center">
                    <span className="truncate">{webchat.name}</span>
                    <LockBadge resourceId={webchat.id} />
                  </div>
                }
              />
              <TooltipContent>
                <p>{webchat.name}</p>
              </TooltipContent>
            </Tooltip>
            <InboxContactCountCell inboxId={webchat.inboxId} />
          </div>
        )
      },
      enableHiding: false,
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => (
        <DataTableColumnHeader
          column={column}
          title={t("fields.updatedAt.label")}
        />
      ),
      cell: ({ row }) => {
        const date = row.getValue("updatedAt") as Date
        return (
          <div className="text-sm">{format(date, "MM/dd/yyyy h:mm a")}</div>
        )
      },
      enableHiding: false,
    },
    // {
    //   accessorKey: "enable",
    //   header: ({ column }) => (
    //     <DataTableColumnHeader
    //       column={column}
    //       title={t("fields.enable.label")}
    //     />
    //   ),
    //   cell: ({ row }) => {
    //     const enable = row.getValue("enable") as boolean

    //     return (
    //       <Switch
    //         checked={enable}
    //         onChange={() => setRowAction({ row, variant: "enable" })}
    //       />
    //     )
    //   },
    // },
    {
      id: "actions",
      cell: ({ row }) => {
        const webchat = row.original

        return (
          <div className="flex items-center justify-end gap-2">
            <ChannelHealthSheet inboxId={webchat.inboxId} />
            <Button
              aria-label={t("actions.openWebchat")}
              onClick={() => {
                // Open webchat in new tab
                const url = `/webchat?workspaceId=${webchat.workspaceId}&webchatId=${webchat.id}`
                window.open(url, "_blank")
              }}
              size="sm"
              variant="ghost"
            >
              <ExternalLinkIcon className="h-4 w-4" />
            </Button>
            <EmbedCodeDialog webchat={webchat}>
              <Button
                aria-label={t("actions.getEmbedCode")}
                size="sm"
                variant="ghost"
              >
                <CodeIcon className="h-4 w-4" />
              </Button>
            </EmbedCodeDialog>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label={t("actions.openMenu")}
                    className="h-8 w-8 p-0"
                    variant="ghost"
                  >
                    <MoreHorizontalIcon className="h-4 w-4" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  render={
                    <Link
                      className={buttonVariants({
                        size: "sm",
                        variant: "ghost",
                        className: "w-full justify-start",
                      })}
                      href={`/space/${webchat.workspaceId}/webchats/${webchat.id}/edit`}
                    >
                      {t("actions.edit")}
                    </Link>
                  }
                />
                <UndeletableGuard resourceId={row.original.id}>
                  {(disabled) => (
                    <DropdownMenuItem
                      className="text-destructive"
                      disabled={disabled}
                      onClick={() =>
                        setRowAction({
                          row,
                          variant: "delete",
                        })
                      }
                    >
                      {t("actions.delete")}
                    </DropdownMenuItem>
                  )}
                </UndeletableGuard>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )
      },
    },
  ]
}
