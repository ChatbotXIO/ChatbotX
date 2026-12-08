import type { AdsConversionChannel } from "@chatbotx.io/database/schema"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { destinationRefKey } from "../conversions/destination-key"
import { resolveIntegrationDestinations } from "../conversions/destination-ref"
import type { ConversionDestinationRef } from "../conversions/schema"
import { resolveMetaDestination } from "../meta-conversions/destination"
import { MetaConversionsRequestError } from "../meta-conversions/errors"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  type AdsEligibleChannel,
  isAdsEligibleChannel,
  perChannelIntegrationIdsOrNull,
} from "./channel-fields"

/** The destination of a rule: the channel integration its foreign key names. */
export type RuleDestination = {
  destinationKey: string
  channel: AdsEligibleChannel
  integrationId: string
  /** Conversions API is connected: a rule only makes sense where events can be sent. */
  connected: boolean
}

/**
 * The destination a `destinationKey` names, resolved inside the workspace (a key
 * of another workspace, a gone inbox or an unsupported login resolves to null).
 */
export async function resolveRuleDestination(input: {
  workspaceId: string
  destinationKey: string
}): Promise<RuleDestination | null> {
  const destination = await resolveMetaDestination(input)
  if (!(destination && isAdsEligibleChannel(destination.channel))) {
    return null
  }
  return {
    destinationKey: destination.destinationKey,
    channel: destination.channel,
    integrationId: destination.integrationId,
    connected: destination.connection === "connected",
  }
}

/**
 * The channel and integration columns a rule request stores. `destinationKey`
 * names them in one value (a key that names nothing in the workspace is
 * `destinationNotFound`); without it the caller's `channel` is kept and its
 * integration ids stay as sent. A request with neither is `destinationRequired`.
 */
export async function resolveRuleColumns(input: {
  workspaceId: string
  destinationKey?: string
  channel?: AdsConversionChannel
}): Promise<
  { channel: AdsConversionChannel } & Partial<
    ReturnType<typeof perChannelIntegrationIdsOrNull>
  >
> {
  const { destinationKey, channel } = input
  if (!destinationKey) {
    if (!channel) {
      throw new MetaConversionsRequestError("destinationRequired")
    }
    return { channel }
  }
  const destination = await resolveRuleDestination({
    workspaceId: input.workspaceId,
    destinationKey,
  })
  if (!destination) {
    throw new MetaConversionsRequestError("destinationNotFound")
  }
  return {
    channel: destination.channel,
    ...perChannelIntegrationIdsOrNull(
      destination.channel,
      destination.integrationId,
    ),
  }
}

/**
 * The destination each rule reports to, named: its key, what it is and its
 * name. One keyed read per channel and one of the names for the whole page, so
 * a client never pages through every destination to label a rule. A rule whose
 * channel carries no integration (the dead `facebook` value) has none.
 */
export async function withRuleDestinations<
  TRule extends AdsConversionRuleModel,
>(
  workspaceId: string,
  rules: TRule[],
): Promise<(TRule & { destination: ConversionDestinationRef | null })[]> {
  const ofRule = (rule: TRule) => {
    if (!isAdsEligibleChannel(rule.channel)) {
      return null
    }
    const integrationId = rule[ADS_INTEGRATION_FK_BY_CHANNEL[rule.channel]]
    return integrationId ? { channel: rule.channel, integrationId } : null
  }
  const destinations = await resolveIntegrationDestinations(
    workspaceId,
    rules.flatMap((rule) => ofRule(rule) ?? []),
  )

  return rules.map((rule) => {
    const integration = ofRule(rule)
    return {
      ...rule,
      destination: integration
        ? (destinations.get(
            destinationRefKey(integration.channel, integration.integrationId),
          ) ?? null)
        : null,
    }
  })
}
