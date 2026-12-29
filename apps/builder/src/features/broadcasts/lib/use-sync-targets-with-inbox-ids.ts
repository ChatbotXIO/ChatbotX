import { useEffect } from "react"
import { useFormContext } from "react-hook-form"
import type { BroadcastTargetRequest } from "../schema/action"
import {
  hasSameTargetReferences,
  syncTargetsWithInboxIds,
} from "./broadcast-targets"

/**
 * Keeps the form's `targets` aligned with the page multi-select (`inboxIds`).
 * Keyed by value so it runs when the selection changes, not on every render; a
 * write that already left both lists consistent (the content set rows') finds
 * nothing to change.
 */
export function useSyncTargetsWithInboxIds(input: {
  enabled: boolean
  inboxIds: readonly string[]
}) {
  const { getValues, setValue } = useFormContext()
  const inboxIdsKey = input.inboxIds.join(",")
  // biome-ignore lint/correctness/useExhaustiveDependencies: `inboxIdsKey` stands in for `input.inboxIds` by value
  useEffect(() => {
    if (!input.enabled) {
      return
    }
    const currentTargets = (getValues("targets") ??
      []) as BroadcastTargetRequest[]
    const synced = syncTargetsWithInboxIds(currentTargets, input.inboxIds)
    if (!hasSameTargetReferences(currentTargets, synced)) {
      setValue("targets", synced, { shouldValidate: true })
    }
  }, [inboxIdsKey, input.enabled, getValues, setValue])
}
