"use client"

import { useTranslations } from "next-intl"
import { type ReactNode, useId, useState } from "react"
import { SectionFrame } from "@/components/section-panel"
import { BROADCASTS_PANEL_COOKIE } from "../lib/broadcast-status"
import { BroadcastStatusPanel } from "./broadcast-status-panel"
import { BroadcastsToolbar } from "./broadcasts-toolbar"

export function BroadcastsListShell({
  defaultPanelOpen,
  children,
}: {
  defaultPanelOpen: boolean
  children: ReactNode
}) {
  const t = useTranslations()
  const navId = useId()
  const [panelOpen, setPanelOpen] = useState(defaultPanelOpen)

  return (
    <SectionFrame
      section={{
        cookie: BROADCASTS_PANEL_COOKIE,
        isOpen: panelOpen,
        nav: <BroadcastStatusPanel navId={navId} open={panelOpen} />,
        navId,
        onOpenChange: setPanelOpen,
        title: t("broadcasts.title"),
      }}
    >
      <BroadcastsToolbar />
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {children}
      </div>
    </SectionFrame>
  )
}
