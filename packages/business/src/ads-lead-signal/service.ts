import type { AdsLeadSignalState } from "@chatbotx.io/database/partials"
import { googleAdsConversionEventRepository } from "@chatbotx.io/database/repositories"
import { adsLeadSignalRepository } from "@chatbotx.io/database/repositories/ads-lead"
import type { z } from "zod"
import { redriveAndEnqueue } from "../google-ads/redrive"
import { googleAdsConversionService } from "../google-ads/service"
import { getSignalNetwork } from "./catalog"
import { adsLeadSignalException } from "./errors"
import type { listLeadSignalsOutputSchema } from "./schema"

type SignalList = z.infer<typeof listLeadSignalsOutputSchema>

const MS_PER_MINUTE = 60_000

export const adsLeadSignalService = {
  /**
   * The signals of a workspace (or of one lead), newest first. With a lead it also says how the
   * lead's ad account is set up, so a screen can tell "not set up" from "nothing yet".
   */
  async list(input: {
    workspaceId: string
    leadId?: string
    state?: AdsLeadSignalState
    limit: number
    cursor?: string
  }): Promise<SignalList> {
    const page = await adsLeadSignalRepository.list({
      workspaceId: input.workspaceId,
      leadId: input.leadId,
      states: input.state ? [input.state] : undefined,
      limit: input.limit,
      cursor: input.cursor,
    })
    return {
      items: page.rows,
      nextCursor: page.next,
      setup: input.leadId
        ? await setupOfLead({
            workspaceId: input.workspaceId,
            leadId: input.leadId,
          })
        : null,
    }
  },

  /**
   * Tries a failed signal again. One that never reached the network's sender starts over; one
   * the sender holds a failed record of is redriven there (the same conversion, the same id), so
   * it can never count twice. Anything else is refused.
   */
  async retry(input: { workspaceId: string; signalId: string; now?: Date }) {
    const signal = await adsLeadSignalRepository.findOne(input)
    if (!signal) {
      throw adsLeadSignalException("signalNotFound")
    }
    if (signal.state !== "failed") {
      throw adsLeadSignalException("signalNotRetryable")
    }
    const lead = await adsLeadSignalRepository.findLeadFacts({
      workspaceId: input.workspaceId,
      leadId: signal.leadId,
    })
    if (!lead || lead.erased) {
      throw adsLeadSignalException("signalLeadErased")
    }
    const now = input.now ?? new Date()
    const adapter = getSignalNetwork(signal.network)
    if (
      adapter &&
      now.getTime() - signal.eventTime.getTime() > adapter.retryWindowMs
    ) {
      await adsLeadSignalRepository.expireFailed({
        id: signal.id,
        workspaceId: input.workspaceId,
      })
      throw adsLeadSignalException("signalTooOld")
    }
    const restarted = signal.deliveryRef
      ? await redriveDelivery({
          ...input,
          deliveryRef: signal.deliveryRef,
          now,
        })
      : await adsLeadSignalRepository.resetFailed({
          ...input,
          id: signal.id,
          now,
        })
    if (!restarted) {
      throw adsLeadSignalException("signalNotRetryable")
    }
    return {
      signalId: signal.id,
      state: signal.deliveryRef ? ("handedOff" as const) : ("claimed" as const),
    }
  },
}

/** Redrives the failed record the network's sender holds, then waits on it again. */
const redriveDelivery = async (input: {
  workspaceId: string
  signalId: string
  deliveryRef: string
  now: Date
}): Promise<boolean> => {
  const event = await googleAdsConversionEventRepository.findWorkspaceEvent({
    id: input.deliveryRef,
    workspaceId: input.workspaceId,
  })
  let redriven = false
  if (event?.status === "failed") {
    redriven =
      (
        await googleAdsConversionService.retry({
          id: event.id,
          workspaceId: input.workspaceId,
        })
      ).status === "retried"
  } else if (event?.status === "skipped_no_account") {
    // Skipped for want of the account: the delivery checks it again, so a reconnect is enough.
    redriven =
      (await redriveAndEnqueue(
        {
          id: event.id,
          workspaceId: input.workspaceId,
          fromStatuses: ["skipped_no_account"],
          expectedAttempt: event.attempt,
        },
        input.now,
      )) !== null
  }
  return (
    redriven &&
    (await adsLeadSignalRepository.markRedriven({
      id: input.signalId,
      workspaceId: input.workspaceId,
      nextCheckAt: new Date(input.now.getTime() + MS_PER_MINUTE),
    }))
  )
}

/** How the lead's ad account reports stages; null when the lead has no network that can. */
const setupOfLead = async (input: {
  workspaceId: string
  leadId: string
}): Promise<SignalList["setup"]> => {
  const lead = await adsLeadSignalRepository.findLeadFacts(input)
  const adapter = lead && getSignalNetwork(lead.network)
  if (!(lead && adapter) || lead.source !== "form") {
    return null
  }
  const destination = lead.adAccountId
    ? await adsLeadSignalRepository.findDestination({
        workspaceId: input.workspaceId,
        network: lead.network,
        adAccountId: lead.adAccountId,
      })
    : null
  return {
    network: lead.network,
    availability: adapter.availability,
    configuredStages: adapter.stages.filter(
      (stage) => destination?.stages[stage],
    ),
  }
}
