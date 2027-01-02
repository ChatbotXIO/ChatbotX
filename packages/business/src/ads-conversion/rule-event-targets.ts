import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  type AdEligibleInboxChannel,
  adsConversionEventRepository,
  contactInboxRepository,
} from "@chatbotx.io/database/repositories"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  type AdReferralChannel,
  isAdReferralChannel,
  perChannelIntegrationIdsOrNull,
} from "./channel-fields"
import { supportedAudiencesByChannel } from "./rule-audience"
import type { AdsInsertValues } from "./shared"

/**
 * A contact inbox that rules credit an event to, with the attribution a
 * conversion row needs (all null when no ad reached the chat, which only an
 * `everyone` rule accepts). Resolved for the evaluators that start from a
 * contact (order status, contact info) rather than from one inbox.
 */
export type RuleEventTarget = {
  channel: AdEligibleInboxChannel
  integrationId: string
  contactInboxId: string
  adId: string | null
  /** WhatsApp only. */
  ctwaClid: string | null
  /** WhatsApp only. */
  wabaId: string | null
  /** The rules scoped to this target's destination. */
  rules: AdsConversionRuleModel[]
}

const ruleTargetsIntegration = (
  rule: AdsConversionRuleModel,
  inbox: { channel: AdEligibleInboxChannel; integrationId: string },
): boolean =>
  rule.channel === inbox.channel &&
  rule[ADS_INTEGRATION_FK_BY_CHANNEL[inbox.channel]] === inbox.integrationId

type Attribution = Pick<RuleEventTarget, "adId" | "ctwaClid" | "wabaId">

const noAttribution: Attribution = { adId: null, ctwaClid: null, wabaId: null }

type AttributionCandidate = {
  channel: AdEligibleInboxChannel
  integrationId: string
  contactInboxId: string
}

const attributionKey = (candidate: {
  integrationId: string
  contactInboxId: string
}): string => `${candidate.integrationId}:${candidate.contactInboxId}`

type AttributionRead = {
  integrationId: string
  contactInboxId: string
  attribution: Attribution
}

type AttributionReaderInput = { workspaceId: string; contactInboxIds: string[] }

/**
 * Where a channel's ad attribution lives when it is NOT the ad referral every
 * other channel uses. A WhatsApp event needs its click id and its WABA (the row's
 * CHECK requires both), so a click without them is not attributed.
 */
const channelAttributionReaders: Partial<
  Record<
    AdEligibleInboxChannel,
    (
      input: AttributionReaderInput,
      tx?: DatabaseClient,
    ) => Promise<AttributionRead[]>
  >
> = {
  whatsapp: async (
    input: AttributionReaderInput,
    tx?: DatabaseClient,
  ): Promise<AttributionRead[]> => {
    const rows =
      await adsConversionEventRepository.findAttributionsByContactInboxes(
        input,
        tx,
      )
    return rows.flatMap((row) => {
      const ctwaClid = row.referral?.ctwaClid
      return ctwaClid && row.wabaId
        ? [
            {
              integrationId: row.integrationId,
              contactInboxId: row.id,
              attribution: {
                adId: row.referral?.adId ?? null,
                ctwaClid,
                wabaId: row.wabaId,
              },
            },
          ]
        : []
    })
  },
}

/** Messenger and Instagram: the ad referral of the contact inbox, with no click id. */
const readAdReferralAttributions = async (
  input: AttributionReaderInput & { channel: AdReferralChannel },
  tx?: DatabaseClient,
): Promise<AttributionRead[]> => {
  const rows = await adsConversionEventRepository.findAttributionsByAdReferral(
    input,
    tx,
  )
  return rows.map((row) => ({
    integrationId: row.integrationId,
    contactInboxId: row.id,
    attribution: {
      adId: row.referral?.adId ?? null,
      ctwaClid: null,
      wabaId: null,
    },
  }))
}

/**
 * The ad attribution of the candidate contact inboxes that an ad reached, keyed
 * by `attributionKey`: ONE query per channel however many chats there are. A chat
 * the integration of the candidate does not own is not attributed.
 */
async function resolveAttributions(
  input: { workspaceId: string; candidates: AttributionCandidate[] },
  tx?: DatabaseClient,
): Promise<Map<string, Attribution>> {
  const { workspaceId, candidates } = input
  const attributions = new Map<string, Attribution>()
  const idsByChannel = Map.groupBy(candidates, ({ channel }) => channel)

  for (const [channel, inChannel] of idsByChannel) {
    const contactInboxIds = [
      ...new Set(inChannel.map(({ contactInboxId }) => contactInboxId)),
    ]
    const candidateKeys = new Set(inChannel.map(attributionKey))
    const reader = channelAttributionReaders[channel]
    let reads: AttributionRead[]
    if (reader) {
      reads = await reader({ workspaceId, contactInboxIds }, tx)
    } else if (isAdReferralChannel(channel)) {
      reads = await readAdReferralAttributions(
        { workspaceId, channel, contactInboxIds },
        tx,
      )
    } else {
      continue
    }
    for (const read of reads) {
      const key = attributionKey(read)
      if (candidateKeys.has(key)) {
        attributions.set(key, read.attribution)
      }
    }
  }
  return attributions
}

/**
 * The contact inboxes of each contact that at least one of `rules` can send for:
 * an `adAttributed` rule only the chats an ad reached, an `everyone` rule every
 * chat of its destination. The ad-eligible inboxes of every contact come from
 * one batched query (the same one the tag fan-out uses), then the attribution of
 * every inbox with a matching rule comes from one query per channel (never one
 * per chat). `contactInboxId` narrows every contact to that one chat (an
 * occurrence that happened in a specific conversation);
 * `everyoneContactInboxId` narrows only the `everyone` rules.
 */
export async function resolveRuleEventTargetsByContact(
  input: {
    workspaceId: string
    contactIds: string[]
    rules: AdsConversionRuleModel[]
    contactInboxId?: string
    everyoneContactInboxId?: string
  },
  tx?: DatabaseClient,
): Promise<Map<string, RuleEventTarget[]>> {
  const { workspaceId, contactIds, contactInboxId, everyoneContactInboxId } =
    input
  // A stored rule its channel cannot serve sends for nobody.
  const rules = input.rules.filter((rule) =>
    supportedAudiencesByChannel[rule.channel].has(rule.audience),
  )
  const targetsByContact = new Map<string, RuleEventTarget[]>()
  if (rules.length === 0 || contactIds.length === 0) {
    return targetsByContact
  }

  const inboxes = await contactInboxRepository.listAdEligibleInboxesByContacts(
    {
      workspaceId,
      contactIds,
      unfilteredChannels: new Set(
        rules
          .filter((rule) => rule.audience === "everyone")
          .map((rule) => rule.channel),
      ),
    },
    tx,
  )
  const scoped = inboxes.flatMap((inbox) => {
    if (
      contactInboxId !== undefined &&
      inbox.contactInboxId !== contactInboxId
    ) {
      return []
    }
    const otherChat =
      everyoneContactInboxId !== undefined &&
      inbox.contactInboxId !== everyoneContactInboxId
    const scopedRules = rules.filter(
      (rule) =>
        ruleTargetsIntegration(rule, inbox) &&
        !(otherChat && rule.audience === "everyone"),
    )
    return scopedRules.length === 0 ? [] : [{ inbox, scopedRules }]
  })
  const attributions = await resolveAttributions(
    {
      workspaceId,
      candidates: scoped.map(({ inbox }) => ({
        channel: inbox.channel,
        integrationId: inbox.integrationId,
        contactInboxId: inbox.contactInboxId,
      })),
    },
    tx,
  )

  for (const { inbox, scopedRules } of scoped) {
    const attribution = attributions.get(
      attributionKey({
        integrationId: inbox.integrationId,
        contactInboxId: inbox.contactInboxId,
      }),
    )
    const targetRules = attribution
      ? scopedRules
      : scopedRules.filter((rule) => rule.audience === "everyone")
    if (targetRules.length > 0) {
      targetsByContact.set(inbox.contactId, [
        ...(targetsByContact.get(inbox.contactId) ?? []),
        {
          channel: inbox.channel,
          integrationId: inbox.integrationId,
          contactInboxId: inbox.contactInboxId,
          ...(attribution ?? noAttribution),
          rules: targetRules,
        },
      ])
    }
  }
  return targetsByContact
}

/** The targets of one contact; see `resolveRuleEventTargetsByContact`. */
export async function resolveRuleEventTargets(
  input: {
    workspaceId: string
    contactId: string
    rules: AdsConversionRuleModel[]
    everyoneContactInboxId?: string
  },
  tx?: DatabaseClient,
): Promise<RuleEventTarget[]> {
  const byContact = await resolveRuleEventTargetsByContact(
    {
      workspaceId: input.workspaceId,
      contactIds: [input.contactId],
      rules: input.rules,
      everyoneContactInboxId: input.everyoneContactInboxId,
    },
    tx,
  )
  return byContact.get(input.contactId) ?? []
}

/** What differs between the events a target's rules store: the rule's own event, its key and its snapshot. */
type RuleEventDetails = Pick<
  AdsInsertValues,
  | "eventType"
  | "sourceEventId"
  | "occurredAt"
  | "value"
  | "currency"
  | "orderId"
  | "storeOrderId"
  | "contents"
>

/** The pending `rule` row of `details` credited to `target`. */
export function ruleEventValues(
  workspaceId: string,
  target: RuleEventTarget,
  details: RuleEventDetails,
): AdsInsertValues {
  return {
    ...details,
    workspaceId,
    channel: target.channel,
    ...perChannelIntegrationIdsOrNull(target.channel, target.integrationId),
    wabaId: target.wabaId,
    ctwaClid: target.ctwaClid,
    source: "rule",
    adId: target.adId,
    contactInboxId: target.contactInboxId,
    capiStatus: "pending",
    capiSentAt: null,
  }
}
