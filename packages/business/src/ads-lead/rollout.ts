import { db } from "@chatbotx.io/database/client"
import { adsLeadRolloutRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { logger } from "../logger"
import { isAdsLeadRolloutHeld, isAdsLeadsDisabled } from "./env"
import {
  ADS_LEAD_INGRESS_READY,
  ADS_LEAD_PROCESSING_FLOOR_AT_ENABLE,
} from "./protocol"

/** Receipts accepted just before the flip wait this long, so attempts of the first processor can finish. */
export const ADS_LEAD_QUIET_PERIOD_MINUTES = 15
/** A builder and a worker must have been heard from this recently. */
const FRESH_NODE_MINUTES = 2
/** Every process heard from this recently must speak the new protocol. */
const NODE_WINDOW_MINUTES = 10
/** A row written by pre-compatibility code this recently blocks the flip. */
const OLD_WRITER_MINUTES = 10
const MIN_FLIP_PROTOCOL = 2
const CONSUMER_NAME = /leadProtocol=(\d+);pid=([^;:\s]+)/

/** The raw client names of the consumers of the queues that must run the new protocol. */
export type LeadQueueConsumers = {
  integration: string[]
  schedule: string[]
  intake: string[]
}

export type AdsLeadRolloutDecision =
  | { kind: "flipped" }
  | { kind: "unchanged"; reason: "alreadyEnabled" | "disabled" }
  | { kind: "refused"; reasons: string[] }

type Node = Awaited<
  ReturnType<typeof adsLeadRolloutRepository.listNodes>
>[number]

/** Whether a consumer name carries a protocol of at least the flip's and a process that heartbeated accordingly. */
const hasMatchingConsumer = (
  names: readonly string[],
  nodes: readonly Node[],
  isReady: (node: Node) => boolean,
): boolean =>
  names.some((name) => {
    const match = CONSUMER_NAME.exec(name)
    if (!match || Number(match[1]) < MIN_FLIP_PROTOCOL) {
      return false
    }
    return nodes.some(
      (node) =>
        node.kind === "worker" &&
        node.processId === match[2] &&
        node.silentSeconds <= FRESH_NODE_MINUTES * 60 &&
        isReady(node),
    )
  })

/**
 * Why the engine must not be switched on now (empty: it may). Everything fails closed:
 * unreachable or empty discovery is a refusal.
 */
const flipRefusals = async (
  tx: Parameters<typeof adsLeadRolloutRepository.listNodes>[0],
  input: {
    consumers: LeadQueueConsumers | null
    ingressReady: boolean
    firstProtocol1At: Date | null
  },
): Promise<string[]> => {
  const reasons: string[] = []
  if (!input.ingressReady) {
    reasons.push("ingressNotBuilt")
  }
  const nodes = await adsLeadRolloutRepository.listNodes(
    tx,
    NODE_WINDOW_MINUTES,
  )
  const isFresh = (node: Node) => node.silentSeconds <= FRESH_NODE_MINUTES * 60
  if (!nodes.some((node) => node.kind === "builder" && isFresh(node))) {
    reasons.push("noBuilderHeartbeat")
  }
  if (!nodes.some((node) => node.kind === "worker" && isFresh(node))) {
    reasons.push("noWorkerHeartbeat")
  }
  if (nodes.some((node) => node.protocol < MIN_FLIP_PROTOCOL)) {
    reasons.push("oldProtocolNode")
  }
  if (
    !(
      input.consumers &&
      hasMatchingConsumer(
        input.consumers.integration,
        nodes,
        (node) => node.protocol >= MIN_FLIP_PROTOCOL,
      ) &&
      hasMatchingConsumer(
        input.consumers.intake,
        nodes,
        (node) => node.protocol >= MIN_FLIP_PROTOCOL,
      ) &&
      hasMatchingConsumer(
        input.consumers.schedule,
        nodes,
        (node) => node.scannerReady,
      )
    )
  ) {
    reasons.push("consumersNotDiscovered")
  }
  if (!(await adsLeadRolloutRepository.catalogReady(tx))) {
    reasons.push("catalogNotReady")
  }
  const facts = await adsLeadRolloutRepository.legacyFacts(
    tx,
    OLD_WRITER_MINUTES,
  )
  if (!input.firstProtocol1At && facts.hasLegacyRows) {
    // Legacy rows with no sign that the compatibility release ever ran: a skipped release.
    reasons.push("deployPreviousReleaseFirst")
  }
  if (facts.hasRecentOldWriter) {
    reasons.push("recentOldWriter")
  }
  return reasons
}

/**
 * The rollout controller (one run; the worker runs it every minute): switches the lead
 * engine from the first processor to receipts when every condition holds, in one transaction
 * under the rollout row's exclusive lock, which waits for every in-flight claim and receipt
 * insert and excludes later ones. Starts the quiet period and raises the processing floor.
 * Never runs while held (stored hold or `ADS_LEADS_ROLLOUT_HOLD`) or while the engine is
 * disabled, and never switches back by itself (`holdAdsLeadRollout` does).
 */
export const runAdsLeadRolloutController = async (input: {
  discoverConsumers: () => Promise<LeadQueueConsumers>
  ingressReady?: boolean
}): Promise<AdsLeadRolloutDecision> => {
  if (isAdsLeadsDisabled()) {
    return { kind: "unchanged", reason: "disabled" }
  }
  const current = await db.transaction((tx) =>
    adsLeadRolloutRepository.readForShare(tx),
  )
  if (current?.mode === "receipts") {
    return { kind: "unchanged", reason: "alreadyEnabled" }
  }
  const consumers = await input.discoverConsumers().catch((err: unknown) => {
    logger.warn({ err }, "ads lead rollout: queue discovery failed")
    return null
  })
  const decision = await db.transaction(
    async (tx): Promise<AdsLeadRolloutDecision> => {
      const row = await adsLeadRolloutRepository.lockForUpdate(tx)
      if (!row) {
        return { kind: "refused", reasons: ["noRolloutRow"] }
      }
      if (row.mode === "receipts") {
        return { kind: "unchanged", reason: "alreadyEnabled" }
      }
      const reasons = row.hold || isAdsLeadRolloutHeld() ? ["hold"] : []
      if (reasons.length === 0) {
        reasons.push(
          ...(await flipRefusals(tx, {
            consumers,
            ingressReady: input.ingressReady ?? ADS_LEAD_INGRESS_READY,
            firstProtocol1At: row.firstProtocol1At
              ? new Date(row.firstProtocol1At)
              : null,
          })),
        )
      }
      if (reasons.length > 0) {
        return { kind: "refused", reasons }
      }
      await adsLeadRolloutRepository.flipToReceipts(tx, {
        quietMinutes: ADS_LEAD_QUIET_PERIOD_MINUTES,
        processingProtocol: ADS_LEAD_PROCESSING_FLOOR_AT_ENABLE,
      })
      return { kind: "flipped" }
    },
  )
  if (decision.kind === "flipped") {
    logger.info("ads lead rollout: receipts switched on, quiet period started")
  } else if (
    decision.kind === "refused" &&
    decision.reasons.includes("deployPreviousReleaseFirst")
  ) {
    logger.warn(
      { reasons: decision.reasons },
      "ads lead rollout refused: deploy the previous release first",
    )
  } else if (decision.kind === "refused") {
    logger.debug({ reasons: decision.reasons }, "ads lead rollout refused")
  }
  return decision
}

/**
 * The way back: holds the rollout and returns to the first processor under the exclusive
 * lock (waits for in-flight acceptances, so no receipt is accepted afterwards), and reports
 * what is still unfinished. Nothing is deleted: the scanner keeps draining. Safe to call
 * again; the hold stays until `releaseAdsLeadRolloutHold`.
 */
export const holdAdsLeadRollout = async (reason: string) => {
  await db.transaction(async (tx) => {
    await adsLeadRolloutRepository.lockForUpdate(tx)
    await adsLeadRolloutRepository.holdAndReturnToLegacy(tx, reason)
  })
  return await adsLeadRolloutRepository.drainStatus()
}

export const releaseAdsLeadRolloutHold = () =>
  adsLeadRolloutRepository.releaseHold()
