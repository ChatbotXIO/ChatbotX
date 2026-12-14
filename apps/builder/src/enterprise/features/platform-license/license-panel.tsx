"use client"

import type { LicenseOverview } from "@chatbotx.io/business/license/deployment"
import { ActivateLicenseCard } from "./license-activate-card"
import { LicenseManageCard } from "./license-manage-card"
import { LicenseStatusCard } from "./license-status-card"
import { LicenseUsageCard } from "./license-usage-card"

/** Card order follows what the admin has to do next. */
export function LicensePanel({ overview }: { overview: LicenseOverview }) {
  const { license, online } = overview
  const status = <LicenseStatusCard key="status" overview={overview} />
  const usage = <LicenseUsageCard key="usage" overview={overview} />
  const manage = <LicenseManageCard key="manage" online={online} />

  let cards: React.ReactNode[]
  const activate = <ActivateLicenseCard key="activate" />

  if (license.state === "missing" && online) {
    // Activating is the only useful action: it goes first.
    cards = [activate, status, usage]
  } else if (license.state === "invalid" && online) {
    // An activation whose token stopped verifying may activate again.
    cards = [status, activate, manage, usage]
  } else if (license.state === "missing" || license.state === "invalid") {
    cards = [status, manage, usage]
  } else {
    cards = [status, usage, manage]
  }

  return <div className="space-y-4">{cards}</div>
}
