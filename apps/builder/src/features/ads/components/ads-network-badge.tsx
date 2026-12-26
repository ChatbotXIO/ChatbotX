"use client"

import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import {
  SiGoogleads,
  SiLine,
  SiMeta,
  SiTelegram,
  SiTiktok,
  SiZalo,
} from "@icons-pack/react-simple-icons"
import { NETWORK_LABELS } from "../lib/ads-time-report"

export const NETWORK_ICONS = {
  meta: SiMeta,
  google: SiGoogleads,
  tiktok: SiTiktok,
  zalo: SiZalo,
  line: SiLine,
  telegram: SiTelegram,
} as const satisfies Record<ContactActivityAdProvider, unknown>

/** The network's mark with its name for hover and screen readers (a brand name, not translated). */
export function NetworkBadge({
  network,
}: {
  network: ContactActivityAdProvider
}) {
  const Icon = NETWORK_ICONS[network]
  return (
    <span className="inline-flex shrink-0" title={NETWORK_LABELS[network]}>
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">{NETWORK_LABELS[network]}</span>
    </span>
  )
}
