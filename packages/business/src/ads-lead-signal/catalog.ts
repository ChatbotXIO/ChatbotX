import type { AdsLeadSignalStage } from "@chatbotx.io/database/partials"
import { LEAD_SIGNAL_MAX_AGE_MS } from "../google-ads/timing"

/** What a network needs before lead status can be sent to it, when it cannot be sent yet. */
export type SignalNeeds = "crmDataset" | "leadManagementScope"

/**
 * What is known of a network without calling it: whether lead status can be sent, which stages
 * it takes and how long after its stage a signal may still be handed over. No vendor client is
 * imported here, so the status change (which is reached by the router and its Edge bundle) can
 * read it; the hand-off itself lives in `adapters.ts`, used by the worker only.
 */
export type SignalNetwork = {
  network: string
  availability: { available: true } | { available: false; needs: SignalNeeds }
  stages: readonly AdsLeadSignalStage[]
  /** Past it the signal is `expired`. */
  retryWindowMs: number
}

/** One entry per network that can have a lead; shared code never branches on the network. */
export const SIGNAL_NETWORKS: Readonly<Record<string, SignalNetwork>> = {
  google: {
    network: "google",
    availability: { available: true },
    // Google counts the form submission itself, so only the later stages are told.
    stages: ["qualified", "converted"],
    retryWindowMs: LEAD_SIGNAL_MAX_AGE_MS,
  },
  // Not built: needs the owner's answers about the CRM dataset the events go to.
  meta: {
    network: "meta",
    availability: { available: false, needs: "crmDataset" },
    stages: ["new", "qualified", "converted"],
    retryWindowMs: LEAD_SIGNAL_MAX_AGE_MS,
  },
  // Not built: needs the Lead Management scope on the TikTok app, and a live test.
  tiktok: {
    network: "tiktok",
    availability: { available: false, needs: "leadManagementScope" },
    stages: ["new", "qualified", "converted"],
    retryWindowMs: LEAD_SIGNAL_MAX_AGE_MS,
  },
}

/** The network of a lead that can have signals; undefined for any other (a conversation lead's `none`). */
export const getSignalNetwork = (network: string): SignalNetwork | undefined =>
  SIGNAL_NETWORKS[network]
