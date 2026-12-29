import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { AdsLeadStatus } from "@chatbotx.io/database/partials"
import {
  adsLeadSignalRepository,
  type LockedLead,
} from "@chatbotx.io/database/repositories/ads-lead"
import { getSignalNetwork } from "./catalog"
import { SIGNAL_UNDO_HOLD_MS, stageOfStatus, stagesUndoneBy } from "./stages"

/**
 * Records what a status change means for the networks, in the transaction of the change (the
 * lead row is locked, so concurrent flips of one lead run one after the other):
 * 1. a move back, or to `lost`, takes back the signals of the stages above it that are still
 *    in their undo hold; a move forward keeps them;
 * 2. a move to a stage the lead's ad account reports writes that stage's signal, frozen: the
 *    time, the value, the click and the destination as they are now. A stage a lead already has
 *    (waiting or used) is never written twice, so flipping back and forth sends nothing again.
 * A test lead, an erased lead, a conversation lead (its conversion goes through Conversions) and a
 * network that cannot send yet write nothing.
 */
export const recordLeadSignals = async (
  input: {
    lead: LockedLead
    workspaceId: string
    toStatus: AdsLeadStatus
    version: number
    value: string | null
    currency: string | null
    now: Date
  },
  tx: DatabaseClient,
): Promise<void> => {
  const { lead } = input
  if (lead.source !== "form" || lead.isTest || lead.erasedAt) {
    return
  }
  const adapter = getSignalNetwork(lead.network)
  // The destination first, then the signals: the same order a change of the destination takes
  // its locks in (the destination row, then the waiting signals), so the two never wait on each
  // other. It is held until this transaction ends, so dropping a stage waits for the signal made
  // here, then takes it back.
  const destination =
    adapter?.availability.available && lead.adAccountId
      ? await adsLeadSignalRepository.findDestination(
          {
            workspaceId: input.workspaceId,
            network: lead.network,
            adAccountId: lead.adAccountId,
            lock: "share",
          },
          tx,
        )
      : null
  await adsLeadSignalRepository.cancelPending(
    { leadId: lead.id, stages: stagesUndoneBy(input.toStatus) },
    tx,
  )
  const stage = stageOfStatus(input.toStatus)
  if (!(stage && adapter?.stages.includes(stage) && lead.adAccountId)) {
    return
  }
  const choice = destination?.stages[stage]
  if (!choice) {
    return
  }
  await adsLeadSignalRepository.insert(
    {
      workspaceId: input.workspaceId,
      leadId: lead.id,
      network: lead.network,
      adAccountId: lead.adAccountId,
      stage,
      state: "pending",
      reason: null,
      statusVersion: input.version,
      nextAttemptAt: new Date(input.now.getTime() + SIGNAL_UNDO_HOLD_MS),
      eventTime: input.now,
      value: input.value,
      currency: input.currency,
      destination: {
        conversionActionId: choice.conversionActionId,
        customerId: lead.adAccountId,
        conversionCustomerId: choice.conversionCustomerId,
      },
      clickId: lead.clickId,
    },
    tx,
  )
}
