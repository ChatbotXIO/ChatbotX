import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { AdsLeadSignalReason } from "@chatbotx.io/database/partials"
import type { LockedDueSignal } from "@chatbotx.io/database/repositories/ads-lead"
import { recordGoogleAdsLeadConversion } from "../google-ads/record-lead-conversion"
import { SIGNAL_NETWORKS, type SignalNetwork } from "./catalog"
import {
  type LeadConsentTemplateResolver,
  resolveLeadGoogleConsent,
} from "./consent"

/** What a hand-off to a network came to. Only the network's adapter decides it; the sender acts on it. */
export type SignalHandoff =
  /** The network's own sender holds the conversion now; `afterCommit` queues it. */
  | { kind: "handedOff"; deliveryRef: string; afterCommit: () => Promise<void> }
  /** Not handed over; the error table says whether that is a skip, a failure to fix, or a wait. */
  | { kind: "refused"; reason: AdsLeadSignalReason }

/** What a hand-off may need from the worker. */
export type SignalHandoffDeps = {
  resolveConsentTemplates?: LeadConsentTemplateResolver
}

export type SignalAdapter = SignalNetwork & {
  /** The credential admission counts against. */
  credentialKey: (signal: LockedDueSignal) => string
  handoff: (
    signal: LockedDueSignal,
    tx: DatabaseClient,
    deps: SignalHandoffDeps,
  ) => Promise<SignalHandoff>
}

const googleAdapter: SignalAdapter = {
  ...SIGNAL_NETWORKS.google,
  credentialKey: (signal) =>
    signal.destination?.customerId ?? signal.adAccountId,
  async handoff(signal, tx, deps) {
    if (!(signal.destination && signal.clickId)) {
      return { kind: "refused", reason: "noClickId" }
    }
    const consent = await resolveLeadGoogleConsent({
      workspaceId: signal.workspaceId,
      contactId: signal.leadContactId,
      resolveTemplates: deps.resolveConsentTemplates,
    })
    if (!consent.ok) {
      return { kind: "refused", reason: "consentInvalid" }
    }
    const recorded = await recordGoogleAdsLeadConversion(
      {
        workspaceId: signal.workspaceId,
        signalId: signal.id,
        destination: signal.destination,
        clickId: signal.clickId,
        clickReceivedAt:
          signal.leadSubmittedAt ?? signal.leadReceivedAt ?? signal.eventTime,
        occurredAt: signal.eventTime,
        value: signal.value,
        currency: signal.currency,
        consent: consent.consent,
      },
      tx,
    )
    switch (recorded.status) {
      case "recorded":
        return {
          kind: "handedOff",
          deliveryRef: recorded.event.id,
          afterCommit: recorded.enqueue,
        }
      case "noAccount":
        return { kind: "refused", reason: "needsReconnect" }
      case "accountChanged":
        return { kind: "refused", reason: "accountChanged" }
      case "actionUnavailable":
        return { kind: "refused", reason: "actionUnavailable" }
      case "invalidValue":
        return { kind: "refused", reason: "invalidValue" }
      default: {
        const exhaustive: never = recorded
        throw new Error(`Unhandled hand-off: ${String(exhaustive)}`)
      }
    }
  },
}

/** Not built: the entry exists so the API and the screens say what is missing, and no request is ever made. */
const unavailableAdapter = (network: SignalNetwork): SignalAdapter => ({
  ...network,
  credentialKey: (signal) => signal.adAccountId,
  handoff: () => {
    throw new Error(`Lead signals are not available for ${network.network}`)
  },
})

export const SIGNAL_ADAPTERS: Readonly<Record<string, SignalAdapter>> = {
  google: googleAdapter,
  meta: unavailableAdapter(SIGNAL_NETWORKS.meta as SignalNetwork),
  tiktok: unavailableAdapter(SIGNAL_NETWORKS.tiktok as SignalNetwork),
}

/** The adapter of a network that can have signals; undefined for any other. */
export const getSignalAdapter = (network: string): SignalAdapter | undefined =>
  SIGNAL_ADAPTERS[network]
