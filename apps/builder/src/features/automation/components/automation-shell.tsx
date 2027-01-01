"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { PanelLeftOpenIcon } from "lucide-react"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { SHELL_BLEED_CLASS, SHELL_CONTENT_CLASS } from "@/components/full-bleed"
import { usePendingPathname } from "@/components/navigation-pending"
import { isFullScreenWorkspaceRoute } from "@/components/workspace-skeletons"
import type { PermissionsInput } from "@/lib/auth/permission-routes"
import { setClientCookie } from "@/lib/cookies"
import {
  AUTOMATION_PANEL_COOKIE,
  AUTOMATION_PANEL_COOKIE_MAX_AGE,
  buildAutomationMenu,
} from "../lib/automation-menu"
import { AutomationPanel, AutomationPhoneRow } from "./automation-panel"

/**
 * Adds the Automation section menu around the section's pages; every other page,
 * and one this member has no menu item for, is laid out as without it.
 *
 * It wraps the pending boundary and follows the destination of a navigation, so
 * the menu stays while a section page loads. The elements around `children` are
 * the same in and out of the section (`contents` takes them out of the layout):
 * changing them would remount the page still mounted behind the skeleton.
 */
export function AutomationShell({
  workspaceId,
  permissions,
  defaultPanelOpen,
  children,
}: {
  workspaceId: string
  permissions: PermissionsInput
  defaultPanelOpen: boolean
  children: ReactNode
}) {
  const t = useTranslations()
  const currentPathname = usePathname()
  const pathname = usePendingPathname() ?? currentPathname
  const [panelOpen, setPanelOpen] = useState(defaultPanelOpen)
  const { items, activeItem } = buildAutomationMenu({
    workspaceId,
    permissions,
    pathname,
  })

  const inSection =
    activeItem !== undefined && !isFullScreenWorkspaceRoute(pathname)

  const updatePanel = (open: boolean) => {
    setPanelOpen(open)
    setClientCookie(
      AUTOMATION_PANEL_COOKIE,
      String(open),
      AUTOMATION_PANEL_COOKIE_MAX_AGE,
    )
  }

  return (
    <div
      className={
        inSection
          ? cn(
              SHELL_BLEED_CLASS,
              "flex min-h-0 min-w-0 flex-1 flex-col md:flex-row",
            )
          : "contents"
      }
    >
      {inSection && panelOpen && (
        <AutomationPanel
          activeItem={activeItem}
          items={items}
          onCollapse={() => updatePanel(false)}
        />
      )}
      {inSection && (
        <AutomationPhoneRow activeItem={activeItem} items={items} />
      )}
      <div
        className={
          inSection
            ? cn("flex min-w-0 flex-1 flex-col", SHELL_CONTENT_CLASS)
            : "contents"
        }
      >
        {inSection && !panelOpen && (
          <Button
            aria-label={t("actions.expand")}
            className="hidden self-start md:flex"
            onClick={() => updatePanel(true)}
            size="icon"
            variant="outline"
          >
            <PanelLeftOpenIcon aria-hidden="true" className="rtl:rotate-180" />
          </Button>
        )}
        {children}
      </div>
    </div>
  )
}
