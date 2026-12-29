import type {
  AdsLeadSignalStage,
  AdsLeadSignalStageChoices,
} from "@chatbotx.io/database/partials"
import {
  type AdsLeadSignalDestinationRecord,
  adsLeadSignalRepository,
} from "@chatbotx.io/database/repositories/ads-lead"
import type { z } from "zod"
import { ensureLeadSignalsFloor } from "../ads-lead/capability"
import { sendableActionsOf } from "../google-ads/order-purchase"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
import { getSignalNetwork, SIGNAL_NETWORKS } from "./catalog"
import { adsLeadSignalException } from "./errors"
import type {
  listLeadSignalDestinationsOutputSchema,
  setLeadSignalDestinationInputSchema,
  testLeadSignalDestinationInputSchema,
  testLeadSignalDestinationOutputSchema,
} from "./schema"

type DestinationItem = z.infer<
  typeof listLeadSignalDestinationsOutputSchema
>["destinations"][number]
type SetInput = z.infer<typeof setLeadSignalDestinationInputSchema>
type TestInput = z.infer<typeof testLeadSignalDestinationInputSchema>
type TestOutput = z.infer<typeof testLeadSignalDestinationOutputSchema>

type GoogleAccount = {
  customerId: string
  name: string | null
  conversionCustomerId: string | null
  isReady: boolean
  actions: Awaited<ReturnType<typeof sendableActionsOf>>["actions"]
}

/** The workspace's connected Google Ads account, or null. */
const loadGoogleAccount = async (
  workspaceId: string,
): Promise<GoogleAccount | null> => {
  const setup = await integrationGoogleAdsService.getSetup(workspaceId)
  if (!setup) {
    return null
  }
  const { actions } = await sendableActionsOf(workspaceId)
  return {
    customerId: setup.integration.customerId,
    name: setup.integration.descriptiveName,
    conversionCustomerId: setup.integration.conversionCustomerId,
    isReady: setup.readiness === "ready",
    actions,
  }
}

const itemOf = (input: {
  network: string
  adAccountId: string | null
  adAccountName: string | null
  record: AdsLeadSignalDestinationRecord | null
  account: GoogleAccount | null
}): DestinationItem => {
  const adapter = SIGNAL_NETWORKS[input.network]
  const stages: DestinationItem["stages"] = {}
  for (const stage of Object.keys(
    input.record?.stages ?? {},
  ) as AdsLeadSignalStage[]) {
    const choice = input.record?.stages[stage]
    if (choice) {
      stages[stage] = {
        conversionActionId: choice.conversionActionId,
        conversionActionName:
          input.account?.actions.find(
            ({ id }) => id === choice.conversionActionId,
          )?.name ?? null,
      }
    }
  }
  const choices = Object.values(input.record?.stages ?? {})
  return {
    network: input.network,
    adAccountId: input.adAccountId,
    adAccountName: input.adAccountName,
    availability: adapter.availability,
    supportedStages: [...adapter.stages],
    stages,
    needsSaveAgain:
      input.account !== null &&
      choices.some(
        (choice) =>
          choice?.conversionCustomerId !== input.account?.conversionCustomerId,
      ),
    conversionActions: input.account?.actions ?? [],
  }
}

export const adsLeadSignalDestinationService = {
  /**
   * Every network's lead status destination: Google Ads with its connected account and the
   * actions it can receive, and one entry for each network that cannot send yet, saying what it
   * needs. An account that was saved earlier and is no longer the connected one is listed too.
   */
  async list(input: { workspaceId: string }): Promise<{
    destinations: DestinationItem[]
  }> {
    const [records, account] = await Promise.all([
      adsLeadSignalRepository.listDestinations(input.workspaceId),
      loadGoogleAccount(input.workspaceId),
    ])
    const destinations: DestinationItem[] = []
    for (const adapter of Object.values(SIGNAL_NETWORKS)) {
      if (!adapter.availability.available) {
        destinations.push(
          itemOf({
            network: adapter.network,
            adAccountId: null,
            adAccountName: null,
            record: null,
            account: null,
          }),
        )
        continue
      }
      const known = records.filter(({ network }) => network === adapter.network)
      const connected = account?.customerId
      if (
        connected &&
        !known.some(({ adAccountId }) => adAccountId === connected)
      ) {
        destinations.push(
          itemOf({
            network: adapter.network,
            adAccountId: connected,
            adAccountName: account.name,
            record: null,
            account,
          }),
        )
      }
      for (const record of known) {
        destinations.push(
          itemOf({
            network: adapter.network,
            adAccountId: record.adAccountId,
            adAccountName:
              record.adAccountId === connected ? (account?.name ?? null) : null,
            record,
            account: record.adAccountId === connected ? account : null,
          }),
        )
      }
    }
    return { destinations }
  },

  /**
   * Saves which stages one ad account reports and where (it replaces what was saved). Needs a
   * network that can send, a stage that network takes, the connected account, an action that can
   * receive conversions, and different actions for different stages. Signals still waiting for a
   * stage that was dropped are taken back; frozen signals of kept stages are not changed.
   */
  async set(
    input: SetInput & { workspaceId: string; userId: string | null },
  ): Promise<DestinationItem> {
    const adapter = getSignalNetwork(input.network)
    if (!adapter?.availability.available) {
      throw adsLeadSignalException("networkNotAvailable")
    }
    const account = await loadGoogleAccount(input.workspaceId)
    const chosen = (Object.keys(input.stages) as AdsLeadSignalStage[]).filter(
      (stage) => input.stages[stage],
    )
    // Turning everything off needs no connection, so an account that is gone can still be cleared.
    const mustBeConnected = chosen.length > 0
    if (
      mustBeConnected &&
      !(
        account?.isReady &&
        account.conversionCustomerId &&
        account.customerId === input.adAccountId
      )
    ) {
      throw adsLeadSignalException("accountNotConnected")
    }
    const stages: AdsLeadSignalStageChoices = {}
    for (const stage of chosen) {
      const choice = input.stages[stage]
      if (!(choice && account?.conversionCustomerId)) {
        continue
      }
      if (!adapter.stages.includes(stage)) {
        throw adsLeadSignalException("stageNotSupported")
      }
      if (!account.actions.some(({ id }) => id === choice.conversionActionId)) {
        throw adsLeadSignalException("actionNotUsable")
      }
      stages[stage] = {
        conversionActionId: choice.conversionActionId,
        conversionCustomerId: account.conversionCustomerId,
      }
    }
    const actionIds = Object.values(stages).map(
      ({ conversionActionId }) => conversionActionId,
    )
    if (new Set(actionIds).size !== actionIds.length) {
      throw adsLeadSignalException("sameActionForStages")
    }
    if (actionIds.length > 0) {
      // Older processes must refuse to change a status or erase a lead from here on.
      await ensureLeadSignalsFloor()
    }
    await adsLeadSignalRepository.setDestination({
      workspaceId: input.workspaceId,
      network: input.network,
      adAccountId: input.adAccountId,
      stages,
      updatedByUserId: input.userId,
    })
    const record = await adsLeadSignalRepository.findDestination({
      workspaceId: input.workspaceId,
      network: input.network,
      adAccountId: input.adAccountId,
    })
    return itemOf({
      network: input.network,
      adAccountId: input.adAccountId,
      adAccountName:
        account?.customerId === input.adAccountId ? account.name : null,
      record,
      account: account?.customerId === input.adAccountId ? account : null,
    })
  },

  /**
   * Checks the saved action of a stage with Google without recording a conversion (the
   * `validateOnly` check Google Ads settings already use), with the click of the account's latest
   * lead or one the caller passes.
   */
  async test(input: TestInput & { workspaceId: string }): Promise<TestOutput> {
    const adapter = getSignalNetwork(input.network)
    if (!adapter?.availability.available) {
      throw adsLeadSignalException("networkNotAvailable")
    }
    const record = await adsLeadSignalRepository.findDestination(input)
    const choice = record?.stages[input.stage]
    if (!choice) {
      throw adsLeadSignalException("stageNotSet")
    }
    const clickId =
      input.clickId ?? (await adsLeadSignalRepository.findLatestClickId(input))
    if (!clickId) {
      throw adsLeadSignalException("noClickToTest")
    }
    const result = await integrationGoogleAdsService.validateIngest({
      workspaceId: input.workspaceId,
      conversionActionId: choice.conversionActionId,
      clickIdType: "gclid",
      clickId,
    })
    return result.ok ? { ok: true } : { ok: false, code: result.code }
  },
}
