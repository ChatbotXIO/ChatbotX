import { McpConnectGuide } from "./components/mcp-connect-guide"
import { McpConnectorDeletesSwitch } from "./components/mcp-connector-deletes-switch"
import { McpOAuthGrantsTable } from "./components/mcp-oauth-grants-table"
import { McpUnavailableNotice } from "./components/mcp-unavailable-notice"
import type { McpOAuthGrantDto } from "./schema/grant-dto"

/** Connect endpoints; null on a host where connecting is not offered. */
export type McpConnectTargets = {
  builderUrl: string
  mcpUrl: string
} | null

type ManageMcpConnectorProps = {
  connect: McpConnectTargets
  /** A reseller domain: hide the platform-branded snippets. */
  isWhiteLabel?: boolean
  grants: McpOAuthGrantDto[]
  /** The workspace setting "Allow Claude to delete data". */
  deletesAllowed: boolean
  /** Whether the viewer is a workspace admin (owner, superAdmin). */
  canChangeDeletes: boolean
  workspaceId: string
}

export const ManageMcpConnector = ({
  canChangeDeletes,
  connect,
  deletesAllowed,
  grants,
  isWhiteLabel = false,
  workspaceId,
}: ManageMcpConnectorProps) => (
  <div className="min-w-0 space-y-6">
    {connect ? (
      <McpConnectGuide
        builderUrl={connect.builderUrl}
        isWhiteLabel={isWhiteLabel}
        mcpUrl={connect.mcpUrl}
        workspaceId={workspaceId}
      />
    ) : (
      <McpUnavailableNotice />
    )}
    <McpConnectorDeletesSwitch
      allowed={deletesAllowed}
      canChange={canChangeDeletes}
      workspaceId={workspaceId}
    />
    <McpOAuthGrantsTable grants={grants} workspaceId={workspaceId} />
  </div>
)
