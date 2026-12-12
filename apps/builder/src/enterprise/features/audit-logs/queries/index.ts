import {
  assertLicenseFeature,
  workspaceMemberService,
} from "@chatbotx.io/business"
import { listAuditLogs as listAuditLogsService } from "@chatbotx.io/business/audit"
import type { PaginatedResponse } from "@/features/common/schema/pagination"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import type { AuditLogResource } from "../schema"
import {
  type ListAuditLogsRequest,
  parseAuditLogsDateRange,
} from "../schema/query"

export type AuditLogAdminOption = {
  id: string
  label: string
}

export async function listAuditLogs(
  input: ListAuditLogsRequest,
): Promise<PaginatedResponse<AuditLogResource>> {
  // Defense in depth behind the page's own `auditLog` check: the page only
  // blocks rendering, not direct invocations of this query.
  await assertLicenseFeature("auditLog")
  await assertWorkspaceSuperAdmin(input.workspaceId)

  const dateRange = parseAuditLogsDateRange(input)

  return await listAuditLogsService({
    workspaceId: input.workspaceId,
    page: input.page,
    perPage: input.perPage,
    sort: input.sort,
    keyword: input.keyword,
    userId: input.userId,
    dateRange: { start: dateRange.start, end: dateRange.end },
  })
}

export async function listAuditLogAdmins(
  workspaceId: string,
): Promise<AuditLogAdminOption[]> {
  await assertLicenseFeature("auditLog")
  await assertWorkspaceSuperAdmin(workspaceId)

  const members = await workspaceMemberService.listByWorkspaceId({
    workspaceId,
  })

  return members
    .filter((member) => member.permissions.superAdmin)
    .map((member) => ({
      id: member.user.id,
      label: member.user.name || member.user.email || member.user.id,
    }))
}
