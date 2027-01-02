"use client"

import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import { DataTable } from "@chatbotx.io/ui/components/data-table/data-table"
import { DataTableColumnHeader } from "@chatbotx.io/ui/components/data-table/data-table-column-header"
import { DataTableToolbar } from "@chatbotx.io/ui/components/data-table/data-table-toolbar"
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@chatbotx.io/ui/components/ui/avatar"
import { Button } from "@chatbotx.io/ui/components/ui/button"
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
import { useDataTable } from "@chatbotx.io/ui/hooks/use-data-table"
import type { DataTableRowAction } from "@chatbotx.io/ui/types/data-table"
import type { ColumnDef } from "@tanstack/react-table"
import {
  CheckCircle2Icon,
  CircleDashedIcon,
  MoreHorizontalIcon,
  XCircleIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { use, useMemo, useState } from "react"
import { useUserAvatarUrl } from "@/lib/auth/avatar"
import { DeleteWorkspaceMemberDialog } from "./components/delete-workspace-member"
import { InviteWorkspaceMemberDialog } from "./components/invite-workspace-member"
import { UpdateWorkspaceMemberDialog } from "./components/update-workspace-member"
import type { listWorkspaceMembers } from "./queries"
import type { ListWorkspaceMembersResponse } from "./schema/query"

type WorkspaceMembersTableProps = {
  promises: Promise<[Awaited<ReturnType<typeof listWorkspaceMembers>>]>
  teamMembersAtLimit?: boolean
}

function MemberNameCell({
  member,
}: {
  member: ListWorkspaceMembersResponse["data"][number]
}) {
  const avatarUrl = useUserAvatarUrl(member.user.image)

  return (
    <div className="flex items-center gap-2">
      <Avatar className="size-7 justify-items-center">
        <AvatarImage alt="avatar" src={avatarUrl ?? ""} />
        <AvatarFallback>
          {(member.user.name || "").charAt(0).toUpperCase()}
        </AvatarFallback>
      </Avatar>

      <Tooltip>
        <TooltipTrigger
          render={
            <div className="inline-block max-w-[200px] truncate">
              {member.user.name}
            </div>
          }
        />
        <TooltipContent>
          <p>{member.user.name}</p>
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

type MemberRow = ListWorkspaceMembersResponse["data"][number]

const SECTION_PERMISSION_KEYS = [
  "triggers",
  "webhooks",
  "conversions",
  "ads",
] as const satisfies readonly (keyof WorkspaceMemberPermissions)[]

/** Conversation Intelligence permissions, labelled as in the member form. */
const INTELLIGENCE_PERMISSION_LABELS = {
  editConversationIntelligence: "conversationIntelligence.editIssues",
  verifyConversationCommitments: "conversationIntelligence.verifyCommitments",
  viewConversationEvaluations: "conversationIntelligence.viewEvaluations",
  customizeConversationReports: "conversationIntelligence.customizeReports",
  exportConversationReports: "conversationIntelligence.exportReports",
} as const satisfies Partial<Record<keyof WorkspaceMemberPermissions, string>>

const renderPermissionCell = (enabled: boolean) =>
  enabled ? (
    <CheckCircle2Icon className="size-5 text-primary" />
  ) : (
    <XCircleIcon className="size-5" />
  )

const INTELLIGENCE_PERMISSION_KEYS = Object.keys(
  INTELLIGENCE_PERMISSION_LABELS,
) as (keyof typeof INTELLIGENCE_PERMISSION_LABELS)[]

/** One column for the five Conversation Intelligence permissions: "granted/total", listed in a tooltip. */
const renderIntelligenceCell = (
  permissions: WorkspaceMemberPermissions,
  t: ReturnType<typeof useTranslations>,
) => {
  const granted = INTELLIGENCE_PERMISSION_KEYS.filter((key) =>
    // Not the raw key: a super admin's older row never stored it.
    hasWorkspacePermission(permissions, key),
  )
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={
              granted.length > 0
                ? "font-medium text-primary tabular-nums"
                : "text-muted-foreground tabular-nums"
            }
          >
            {`${granted.length}/${INTELLIGENCE_PERMISSION_KEYS.length}`}
          </span>
        }
      />
      <TooltipContent>
        <ul className="space-y-1">
          {INTELLIGENCE_PERMISSION_KEYS.map((key) => (
            <li className="flex items-center gap-2" key={key}>
              {granted.includes(key) ? (
                <CheckCircle2Icon className="size-4" />
              ) : (
                <XCircleIcon className="size-4 opacity-60" />
              )}
              {t(INTELLIGENCE_PERMISSION_LABELS[key])}
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  )
}

const renderContactsCell = (
  contacts: boolean,
  onlyAssignedContacts: boolean,
  t: ReturnType<typeof useTranslations>,
) => {
  if (contacts) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={<CheckCircle2Icon className="size-5 text-primary" />}
        />
        <TooltipContent>{t("fields.permissions.contacts")}</TooltipContent>
      </Tooltip>
    )
  }

  if (onlyAssignedContacts) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={<CircleDashedIcon className="size-5 text-primary" />}
        />
        <TooltipContent>
          {t("fields.permissions.onlyAssignedContacts")}
        </TooltipContent>
      </Tooltip>
    )
  }

  return <XCircleIcon className="size-5" />
}

export function WorkspaceMembersTable({
  promises,
  teamMembersAtLimit = false,
}: WorkspaceMembersTableProps) {
  const [{ data, pageCount }] = use(promises)
  const t = useTranslations()

  const [rowAction, setRowAction] = useState<DataTableRowAction<
    ListWorkspaceMembersResponse["data"][number]
  > | null>(null)

  const columns = useMemo<ColumnDef<MemberRow>[]>(
    () => [
      {
        id: "name",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.name.label")}
          />
        ),
        cell: ({ row }) => <MemberNameCell member={row.original} />,
        enableHiding: false,
      },
      {
        id: "superAdmin",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.permissions.superAdmin")}
          />
        ),
        cell: ({ row }) =>
          renderPermissionCell(row.original.permissions.superAdmin),
        enableHiding: false,
      },
      {
        id: "analytics",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.permissions.analytics")}
          />
        ),
        cell: ({ row }) =>
          renderPermissionCell(row.original.permissions.analytics),
        enableHiding: false,
      },
      {
        id: "flows",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.permissions.flows")}
          />
        ),
        cell: ({ row }) => renderPermissionCell(row.original.permissions.flows),
        enableHiding: false,
      },
      {
        id: "contacts",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.permissions.contacts")}
          />
        ),
        cell: ({ row }) =>
          renderContactsCell(
            row.original.permissions.contacts,
            row.original.permissions.onlyAssignedContacts,
            t,
          ),
        enableHiding: false,
      },
      {
        id: "emailAndPhone",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.permissions.emailAndPhone")}
          />
        ),
        cell: ({ row }) =>
          renderPermissionCell(row.original.permissions.emailAndPhone),
        enableHiding: false,
      },
      {
        id: "broadcast",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.permissions.broadcast")}
          />
        ),
        cell: ({ row }) =>
          renderPermissionCell(row.original.permissions.broadcast),
        enableHiding: false,
      },
      {
        id: "ecommerce",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.permissions.ecommerce")}
          />
        ),
        cell: ({ row }) =>
          renderPermissionCell(row.original.permissions.ecommerce),
        enableHiding: false,
      },
      ...SECTION_PERMISSION_KEYS.map(
        (key): ColumnDef<MemberRow> => ({
          id: key,
          header: ({ column }) => (
            <DataTableColumnHeader
              column={column}
              title={t(`fields.permissions.${key}`)}
            />
          ),
          cell: ({ row }) =>
            // Not the raw key: a super admin's older row never stored it.
            renderPermissionCell(
              hasWorkspacePermission(row.original.permissions, key),
            ),
          enableHiding: false,
        }),
      ),
      {
        id: "conversationIntelligence",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("conversationIntelligence.insights")}
          />
        ),
        cell: ({ row }) => renderIntelligenceCell(row.original.permissions, t),
        enableHiding: false,
      },
      {
        id: "actions",
        cell: ({ row }) => (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="icon" variant="ghost">
                  <MoreHorizontalIcon className="h-4 w-4" />
                  <span className="sr-only">{t("actions.openMenu")}</span>
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() => setRowAction({ row, variant: "update" })}
              >
                {t("actions.edit")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setRowAction({ row, variant: "delete" })}
                variant="destructive"
              >
                {t("actions.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ),
        enableHiding: false,
      },
    ],
    [t],
  )

  const { table } = useDataTable({
    data,
    columns,
    pageCount,
    initialState: {
      sorting: [{ id: "createdAt", desc: true }],
      columnPinning: { right: ["actions"] },
    },
    getRowId: (originalRow) => originalRow.id,
    shallow: false,
    clearOnDefault: true,
  })

  return (
    <>
      <DataTable table={table}>
        <DataTableToolbar table={table}>
          <InviteWorkspaceMemberDialog atLimit={teamMembersAtLimit} />
        </DataTableToolbar>
      </DataTable>

      <DeleteWorkspaceMemberDialog
        onOpenChange={() => setRowAction(null)}
        open={rowAction?.variant === "delete"}
        workspaceMember={rowAction?.row.original || undefined}
      />

      <UpdateWorkspaceMemberDialog
        onOpenChange={() => setRowAction(null)}
        open={rowAction?.variant === "update"}
        workspaceMember={rowAction?.row.original || null}
      />
    </>
  )
}
