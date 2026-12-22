import z from "zod"

/** What an attribution fact counts (`AdvertisingAttributionFact.outcomeType`). */
export const adsOutcomeTypes = z.enum([
  "conversationStarted",
  "phoneCaptured",
  "orderCreated",
])
export type AdsOutcomeType = z.infer<typeof adsOutcomeTypes>

/** Whether a fact is credited to an ad, to no ad, or no longer counts. */
export const adsAttributionStates = z.enum([
  "attributed",
  "organic",
  "retracted",
])
export type AdsAttributionState = z.infer<typeof adsAttributionStates>

/** Where an order fact's accepted time came from; null means no evidence. */
export const adsOrderAcceptedAtSources = z.enum(["orderEvent", "store"])
export type AdsOrderAcceptedAtSource = z.infer<typeof adsOrderAcceptedAtSources>

/** How phone captures are counted (`AdsSettings.phoneCountMode`). */
export const adsPhoneCountModes = z.enum([
  "perAdClick",
  "perContact",
  "perMessage",
])
export type AdsPhoneCountMode = z.infer<typeof adsPhoneCountModes>
