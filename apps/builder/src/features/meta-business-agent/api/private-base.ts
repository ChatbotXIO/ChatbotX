import { workspacePermissionMiddleware } from "@/middlewares/auth"
import { inboxIdShape, workspaceIdShape } from "../schema/agent"

// The agent tab's session procedures: the same operations as the public API.
// Every member may read; changing anything is a super admin's action (the
// token-based public API has no member roles: its `full` token is the
// equivalent). Test steps, connector logs, tool definitions and tool test runs
// can hold customer data or secrets (the diagnostic data policy), so even their
// reads are super admin only.
export const BASE =
  "/workspaces/{workspaceId}/inboxes/{inboxId}/meta-business-agent"
export const tags = ["Integrations"]

export const inWorkspaceInbox = { ...workspaceIdShape, ...inboxIdShape }
export const inWorkspace = (input: { workspaceId: string }) => input.workspaceId
export const superAdminOnly = workspacePermissionMiddleware("superAdmin")

export const ref = (input: { workspaceId: string; inboxId: string }) => ({
  workspaceId: input.workspaceId,
  inboxId: input.inboxId,
})
