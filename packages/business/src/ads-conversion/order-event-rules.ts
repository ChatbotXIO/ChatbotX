import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { adsConversionRuleRepository } from "@chatbotx.io/database/repositories"
import type { AdsConversionOrderStatus } from "@chatbotx.io/database/schema"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { listMetaDestinations } from "../meta-conversions/destination"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  type AdsEligibleChannel,
  isAdsEligibleChannel,
  perChannelIntegrationIds,
  perChannelIntegrationIdsOrNull,
} from "./channel-fields"
import { invalidateHasTriggerRuleCache } from "./has-trigger-rule-cache"
import { ruleEquivalenceKey } from "./rule-equivalence"
import { editorColumns, type RuleEditor, toInsertValues } from "./rule-values"
import { createAdsConversionRuleInput } from "./schema"

/**
 * The order milestones the store's "Report orders to ads" page reports to Meta
 * on its own, each an Auto send rule (`orderStatus` trigger) per connected
 * destination. `Purchase` is not here: it has its own direct path
 * (`adSignals.meta`) that reaches every buyer, not only ad-attributed ones.
 */
export const metaOrderEventValues = [
  "orderCreated",
  "orderShipped",
  "orderDelivered",
  "orderCanceled",
  "orderReturned",
] as const
export type MetaOrderEvent = (typeof metaOrderEventValues)[number]

/** The order statuses each milestone fires on; `newOrder` and `orderUnpaid` share one "created" occurrence. */
const MILESTONE_STATUSES: Record<MetaOrderEvent, AdsConversionOrderStatus[]> = {
  orderCreated: ["newOrder", "orderUnpaid"],
  orderShipped: ["orderShipped"],
  orderDelivered: ["orderConcluded"],
  orderCanceled: ["orderCancelled"],
  orderReturned: ["orderRefunded"],
}

/** The rule a milestone is: its event on its statuses, valued at the order total. */
export const metaOrderEventRule = (event: MetaOrderEvent) => ({
  eventType: event,
  trigger: {
    type: "orderStatus" as const,
    statuses: MILESTONE_STATUSES[event],
  },
  valueSource: "orderTotal" as const,
})

/** `on`: every connected destination sends it; `partial`: some do (a channel connected later); `off`: none. */
export type MetaOrderEventState = "on" | "partial" | "off"

export type MetaOrderEventView = {
  event: MetaOrderEvent
  state: MetaOrderEventState
  /** Connected destinations with an enabled rule for this event. */
  enabledDestinations: number
}

type ConnectedDestination = {
  destinationKey: string
  channel: AdsEligibleChannel
  integrationId: string
}

const listConnectedDestinations = async (
  workspaceId: string,
): Promise<ConnectedDestination[]> => {
  const destinations = await listMetaDestinations(workspaceId)
  return destinations.flatMap((destination) =>
    destination.connection === "connected" &&
    isAdsEligibleChannel(destination.channel)
      ? [
          {
            destinationKey: destination.destinationKey,
            channel: destination.channel,
            integrationId: destination.integrationId,
          },
        ]
      : [],
  )
}

const ruleIsOnDestination = (
  rule: AdsConversionRuleModel,
  destination: ConnectedDestination,
): boolean =>
  rule.channel === destination.channel &&
  rule[ADS_INTEGRATION_FK_BY_CHANNEL[destination.channel]] ===
    destination.integrationId

/**
 * A rule that reports this milestone on an order status change. Any statuses
 * count, so a seller's own rule for the event (made in Conversions → Sources)
 * shows as on and is never doubled by a second one.
 */
const reportsEvent = (
  rule: AdsConversionRuleModel,
  event: MetaOrderEvent,
): boolean => rule.eventType === event && rule.trigger.type === "orderStatus"

const stateOf = (
  enabledDestinations: number,
  connectedDestinations: number,
): MetaOrderEventState => {
  if (connectedDestinations === 0 || enabledDestinations === 0) {
    return "off"
  }
  return enabledDestinations === connectedDestinations ? "on" : "partial"
}

/** Each milestone's state, derived from the rules themselves: nothing else is stored. */
export async function getMetaOrderEvents(
  workspaceId: string,
): Promise<MetaOrderEventView[]> {
  const [destinations, rules] = await Promise.all([
    listConnectedDestinations(workspaceId),
    adsConversionRuleRepository.listByWorkspace(workspaceId, {
      enabled: true,
    }),
  ])
  return metaOrderEventValues.map((event) => {
    const enabledDestinations = destinations.filter((destination) =>
      rules.some(
        (rule) =>
          ruleIsOnDestination(rule, destination) && reportsEvent(rule, event),
      ),
    ).length
    return {
      event,
      state: stateOf(enabledDestinations, destinations.length),
      enabledDestinations,
    }
  })
}

/**
 * Turns one milestone on for one destination, under the destination's advisory
 * lock (the lock `batchCreate` takes): nothing when an enabled rule already
 * reports it, else re-enables the disabled rule this page made, else creates it.
 */
async function enableOnDestination(
  input: {
    workspaceId: string
    destination: ConnectedDestination
    event: MetaOrderEvent
    editor: RuleEditor
  },
  tx: DatabaseClient,
): Promise<boolean> {
  const { destination, event, editor, workspaceId } = input
  await adsConversionRuleRepository.lockDestination(
    destination.destinationKey,
    tx,
  )
  const rules = await adsConversionRuleRepository.listByWorkspace(
    workspaceId,
    {
      channel: destination.channel,
      ...perChannelIntegrationIds(
        destination.channel,
        destination.integrationId,
      ),
    },
    tx,
  )
  if (rules.some((rule) => rule.enabled && reportsEvent(rule, event))) {
    return false
  }
  const values = toInsertValues(
    createAdsConversionRuleInput.parse({
      ...metaOrderEventRule(event),
      workspaceId,
      channel: destination.channel,
      ...perChannelIntegrationIdsOrNull(
        destination.channel,
        destination.integrationId,
      ),
    }),
    editor,
  )
  const wanted = ruleEquivalenceKey({
    eventType: values.eventType,
    trigger: values.trigger,
    valueSource: values.valueSource ?? "none",
    value: values.value ?? null,
    currency: values.currency ?? null,
    frequency: values.frequency ?? "oncePerDay",
  })
  const disabled = rules.find((rule) => ruleEquivalenceKey(rule) === wanted)
  if (disabled) {
    await adsConversionRuleRepository.update(
      {
        id: disabled.id,
        workspaceId,
        values: { enabled: true, ...editorColumns(editor) },
      },
      tx,
    )
    return true
  }
  await adsConversionRuleRepository.create(values, tx)
  return true
}

/**
 * Turns milestones on or off. On: every connected destination gets the rule
 * (one transaction per destination, so one failing never undoes the others).
 * Off: every enabled rule reporting the event is disabled, kept (not deleted)
 * so its history and any edits stay; it is still listed in Conversions → Sources.
 */
export async function setMetaOrderEvents(input: {
  workspaceId: string
  events: Partial<Record<MetaOrderEvent, boolean>>
  editor: RuleEditor
}): Promise<void> {
  const { workspaceId, editor } = input
  const toEnable = metaOrderEventValues.filter(
    (event) => input.events[event] === true,
  )
  const toDisable = metaOrderEventValues.filter(
    (event) => input.events[event] === false,
  )
  let changed = false

  if (toEnable.length > 0) {
    const destinations = await listConnectedDestinations(workspaceId)
    for (const destination of destinations) {
      const placed = await db.transaction(async (tx) => {
        let any = false
        for (const event of toEnable) {
          any =
            (await enableOnDestination(
              { workspaceId, destination, event, editor },
              tx,
            )) || any
        }
        return any
      })
      changed = changed || placed
    }
  }

  if (toDisable.length > 0) {
    const rules = await adsConversionRuleRepository.listByWorkspace(
      workspaceId,
      { enabled: true },
    )
    const disabling = rules.filter((rule) =>
      toDisable.some((event) => reportsEvent(rule, event)),
    )
    for (const rule of disabling) {
      await adsConversionRuleRepository.update({
        id: rule.id,
        workspaceId,
        values: { enabled: false, ...editorColumns(editor) },
      })
    }
    changed = changed || disabling.length > 0
  }

  if (changed) {
    await invalidateHasTriggerRuleCache(workspaceId)
  }
}
