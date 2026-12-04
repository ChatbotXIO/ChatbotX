"use client"

import { DataTableColumnHeader } from "@chatbotx.io/ui/components/data-table/data-table-column-header"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import type { DataTableRowAction } from "@chatbotx.io/ui/types/data-table"
import type { ColumnDef } from "@tanstack/react-table"
import {
  CopyIcon,
  CopyPlusIcon,
  EllipsisVerticalIcon,
  LinkIcon,
  TextIcon,
  Trash2Icon,
} from "lucide-react"
import Link from "next/link"
import type { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import type { Dispatch, SetStateAction } from "react"
import { LockBadge } from "@/features/templates/components/lock-badge"
import {
  LockedGuard,
  UndeletableGuard,
} from "@/features/templates/components/lock-context"
import { useTenantSettings } from "@/features/tenant"
import { useClipboard } from "@/hooks/use-clipboard"
import { updateAppointmentCalendarActiveAction } from "../actions/update-appointment-calendar-active.action"
import { buildCalendarFullUrl, buildCalendarShortUrl } from "../lib/booking-url"
import type { AppointmentCalendarListItem } from "../schema/resource"

type Props = {
  t: ReturnType<typeof useTranslations>
  setRowAction: Dispatch<
    SetStateAction<DataTableRowAction<AppointmentCalendarListItem> | null>
  >
}

function ActiveCell({
  row,
}: {
  row: { original: AppointmentCalendarListItem }
}) {
  const { execute, isPending } = useAction(
    updateAppointmentCalendarActiveAction.bind(
      null,
      row.original.workspaceId,
      row.original.id,
    ),
    {
      onSuccess: () => {
        row.original.active = !row.original.active
      },
    },
  )
  return (
    <Switch
      checked={row.original.active}
      disabled={isPending}
      onCheckedChange={(value) => execute({ active: value })}
    />
  )
}

/**
 * "Copy short link" (`/ap/{{appointment_code:<id>}}`) and "Copy full link"
 * (`/booking/picker?token={{appointment_token:<id>}}`): both are filled per
 * contact when a flow sends them and open the booking picker signed for that
 * contact.
 */
function CopyCalendarLinkMenuItems({
  calendar,
  shortLabel,
  fullLabel,
}: {
  calendar: AppointmentCalendarListItem
  shortLabel: string
  fullLabel: string
}) {
  const { appUrl } = useTenantSettings()
  const { handleCopy } = useClipboard()

  return (
    <>
      <DropdownMenuItem
        onClick={() => handleCopy(buildCalendarShortUrl(calendar.id))}
      >
        <LinkIcon />
        {shortLabel}
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={() => handleCopy(buildCalendarFullUrl(appUrl, calendar.id))}
      >
        <CopyIcon />
        {fullLabel}
      </DropdownMenuItem>
    </>
  )
}

export function getAppointmentCalendarColumns({
  t,
  setRowAction,
}: Props): ColumnDef<AppointmentCalendarListItem>[] {
  return [
    {
      id: "select",
      header: ({ table }) => (
        <Checkbox
          aria-label={t("actions.selectAll")}
          checked={table.getIsAllPageRowsSelected()}
          className="translate-y-0.5"
          indeterminate={table.getIsSomePageRowsSelected()}
          onCheckedChange={(value) =>
            table.toggleAllPageRowsSelected(Boolean(value))
          }
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          aria-label={t("actions.selectRow")}
          checked={row.getIsSelected()}
          className="translate-y-0.5"
          onCheckedChange={(value) => row.toggleSelected(Boolean(value))}
        />
      ),
      size: 20,
      enableSorting: false,
      enableHiding: false,
    },
    {
      id: "name",
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("fields.name.label")} />
      ),
      cell: ({ row }) => (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="flex max-w-[320px] items-center font-medium">
                <Link
                  className="truncate"
                  href={`/space/${row.original.workspaceId}/appointment-calendars/${row.original.id}/edit`}
                >
                  {row.original.name}
                </Link>
                <LockBadge resourceId={row.original.id} />
              </span>
            }
          />
          <TooltipContent>{row.original.name}</TooltipContent>
        </Tooltip>
      ),
      meta: {
        label: t("fields.name.label"),
        placeholder: t("fields.name.searchPlaceholder"),
        variant: "text",
      },
      enableColumnFilter: true,
      enableSorting: true,
    },
    {
      id: "active",
      accessorKey: "active",
      header: ({ column }) => (
        <DataTableColumnHeader
          column={column}
          title={t("fields.status.label")}
        />
      ),
      cell: ({ row }) => <ActiveCell row={row} />,
      size: 50,
      enableSorting: false,
      enableHiding: false,
    },
    {
      id: "actions",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("actions.actions")} />
      ),
      cell: ({ row }) => (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t("actions.openMenu")}
                className="size-8 p-0"
                variant="ghost"
              >
                <EllipsisVerticalIcon className="size-4" />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <CopyCalendarLinkMenuItems
              calendar={row.original}
              fullLabel={t("publicLinks.copyFullLink")}
              shortLabel={t("publicLinks.copyShortLink")}
            />
            <LockedGuard resourceId={row.original.id}>
              {(locked) => (
                <DropdownMenuItem
                  disabled={locked}
                  onClick={() => setRowAction({ row, variant: "rename" })}
                >
                  <TextIcon />
                  {t("actions.rename")}
                </DropdownMenuItem>
              )}
            </LockedGuard>
            <LockedGuard resourceId={row.original.id}>
              {(locked) => (
                <DropdownMenuItem
                  disabled={locked}
                  onClick={() => setRowAction({ row, variant: "duplicate" })}
                >
                  <CopyPlusIcon />
                  {t("actions.duplicate")}
                </DropdownMenuItem>
              )}
            </LockedGuard>
            <UndeletableGuard resourceId={row.original.id}>
              {(disabled) => (
                <DropdownMenuItem
                  disabled={disabled}
                  onClick={() => setRowAction({ row, variant: "delete" })}
                  variant="destructive"
                >
                  <Trash2Icon />
                  {t("actions.delete")}
                </DropdownMenuItem>
              )}
            </UndeletableGuard>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
      size: 90,
      enableSorting: false,
      enableHiding: false,
    },
  ]
}
