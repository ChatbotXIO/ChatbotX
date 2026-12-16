"use client"

import { createContext, type ReactNode, useContext } from "react"

/** Outside the provider nothing workspace-wide can be changed: fail closed. */
const WorkspaceSettingsAccessContext = createContext(false)

/**
 * Whether the signed-in member may change the workspace's settings: the
 * `superAdmin` workspace permission the settings pages and actions check
 * (`hasWorkspacePermission`), resolved once by the workspace layout. A UI
 * hint only: every write checks it again on the server.
 */
export const WorkspaceSettingsAccessProvider = ({
  canManageSettings,
  children,
}: {
  canManageSettings: boolean
  children: ReactNode
}) => (
  <WorkspaceSettingsAccessContext.Provider value={canManageSettings}>
    {children}
  </WorkspaceSettingsAccessContext.Provider>
)

export const useCanManageWorkspaceSettings = (): boolean =>
  useContext(WorkspaceSettingsAccessContext)
