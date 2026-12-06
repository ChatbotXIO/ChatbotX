import {
  type AdsConversionEventType,
  adsConversionEventTypeValues,
} from "@chatbotx.io/database/schema"
import {
  eventNamesByCatalog,
  type MetaCapiActionSource,
  type MetaCapiEventCatalog,
  metaCapiActionSourcePolicy,
  metaCapiBusinessMessagingEventNames,
} from "@chatbotx.io/utils/meta-capi"
import { adsConversionEventTypeConfig } from "../ads-conversion/event-type-config"
import {
  type MetaConversionsErrorBody,
  metaConversionsErrorBody,
} from "./errors"

/** What a caller of the friendly API names: the internal events plus a free-named one. */
export type FriendlyEvent = AdsConversionEventType | "custom"

/**
 * The Meta name of an internal event in a catalog. The business-messaging
 * catalog uses the name of `adsConversionEventTypeConfig`; the Pixel catalog
 * has `Lead` where business messaging has `LeadSubmitted`, and no order-status
 * events, so only the names that differ are listed.
 */
const pixelEventNameOverrides: Partial<Record<AdsConversionEventType, string>> =
  {
    lead: "Lead",
  }

const catalogEventNames = {
  businessMessaging: (event) =>
    adsConversionEventTypeConfig[event].metaEventName,
  pixel: (event) =>
    pixelEventNameOverrides[event] ??
    adsConversionEventTypeConfig[event].metaEventName,
} satisfies Record<
  MetaCapiEventCatalog,
  (event: AdsConversionEventType) => string
>

/** Every Meta name an internal event is stored under: one per catalog (`LeadSubmitted` in chat, `Lead` in store). */
export const metaEventNamesOf = (event: AdsConversionEventType): string[] => [
  ...new Set(Object.values(catalogEventNames).map((nameOf) => nameOf(event))),
]

type EventNameResult =
  | { ok: true; eventName: string }
  | { ok: false; error: MetaConversionsErrorBody }

const notAvailable = (message: string): EventNameResult => ({
  ok: false,
  error: metaConversionsErrorBody("eventNotAvailable", message),
})

/**
 * The Meta event name a friendly event is sent as for an action source, or why
 * it cannot be. A catalog never gets another catalog's event: `LeadSubmitted`
 * is not a Pixel event and `Lead` is not a business-messaging one.
 */
export function resolveMetaEventName(input: {
  event: FriendlyEvent
  customName?: string
  actionSource: MetaCapiActionSource
}): EventNameResult {
  const policy = metaCapiActionSourcePolicy[input.actionSource]
  if (input.event === "custom") {
    if (!policy.allowsCustomEventNames) {
      return notAvailable(
        "A custom event can only be sent for an in-store customer.",
      )
    }
    const name = input.customName
    if (!name) {
      return {
        ok: false,
        error: metaConversionsErrorBody("customNameRequired"),
      }
    }
    // A name of the business-messaging catalog means something else there.
    return (metaCapiBusinessMessagingEventNames as readonly string[]).includes(
      name,
    ) && !eventNamesByCatalog[policy.eventCatalog].includes(name)
      ? notAvailable(`"${name}" is reserved: pick another customName.`)
      : { ok: true, eventName: name }
  }
  const eventName = catalogEventNames[policy.eventCatalog](input.event)
  if (!eventNamesByCatalog[policy.eventCatalog].includes(eventName)) {
    return notAvailable(
      `${input.event} is only sent for customers chatting with you. For an in-store sale use purchase, lead or custom.`,
    )
  }
  return { ok: true, eventName }
}

/** Whether the Meta event name must carry a value and a currency. */
export const eventRequiresValue = (eventName: string): boolean =>
  eventName === adsConversionEventTypeConfig.purchase.metaEventName

const NON_ALPHANUMERIC = /[^a-z0-9]/g
const MAX_CUSTOM_EVENT_NAME_LENGTH = 50

const eventKey = (name: string): string =>
  name.toLowerCase().replace(NON_ALPHANUMERIC, "")

const friendlyEventsByKey: ReadonlyMap<string, AdsConversionEventType> =
  new Map(adsConversionEventTypeValues.map((event) => [eventKey(event), event]))

/**
 * The Meta event name a file's event cell is sent as for an action source. The
 * cell may hold ChatbotX's own name (`purchase`, `order shipped`), a Meta name of
 * the source's catalog (`LeadSubmitted`, `Purchase`) or, for a source that
 * allows it, a free name. Case and spacing never matter.
 */
export function resolveImportEventName(input: {
  rawName: string
  actionSource: MetaCapiActionSource
}): EventNameResult {
  const friendly = friendlyEventsByKey.get(eventKey(input.rawName))
  if (friendly) {
    return resolveMetaEventName({
      event: friendly,
      actionSource: input.actionSource,
    })
  }
  const policy = metaCapiActionSourcePolicy[input.actionSource]
  const catalogName = eventNamesByCatalog[policy.eventCatalog].find(
    (name) => eventKey(name) === eventKey(input.rawName),
  )
  if (catalogName) {
    return { ok: true, eventName: catalogName }
  }
  return resolveMetaEventName({
    event: "custom",
    customName: input.rawName.trim().slice(0, MAX_CUSTOM_EVENT_NAME_LENGTH),
    actionSource: input.actionSource,
  })
}

/**
 * What names an event in an idempotency key: the same for every spelling of it
 * (`OrderShipped`, `Order Shipped`, `orderShipped`) and independent of the
 * customer kind it ends up sent as.
 */
export const importEventKey = (rawName: string): string =>
  friendlyEventsByKey.get(eventKey(rawName)) ?? eventKey(rawName)
