"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { useState } from "react"
import {
  type BulkSelection,
  isBulkSelected,
  toggleBulkSelection,
} from "../lib/bulk-connect"

/** The ticked destinations of one list, plus whether the last tick had to start a new channel group. */
export function useBulkConnectSelection() {
  const [selection, setSelection] = useState<BulkSelection | null>(null)
  const [hasSplit, setHasSplit] = useState(false)

  return {
    selection,
    hasSplit,
    isSelected: (destinationKey: string) =>
      isBulkSelected(selection, destinationKey),
    toggle: (
      item: Pick<
        ConversionDestinationItem,
        "channel" | "destinationKey" | "integrationId" | "setup"
      >,
    ) => {
      const next = toggleBulkSelection(selection, item)
      setSelection(next.selection)
      setHasSplit(next.startedNewGroup)
    },
    clear: () => {
      setSelection(null)
      setHasSplit(false)
    },
  }
}

export type BulkConnectSelectionState = ReturnType<
  typeof useBulkConnectSelection
>
