import { db } from "@chatbotx.io/database/client"
import { adsLeadRolloutRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { adsLeadTestIntentRepository } from "@chatbotx.io/database/repositories/ads-lead/test-intent"
import { ensureTestLeadFloor } from "./capability"
import { adsLeadException } from "./errors"

/**
 * How long a create request may be unanswered before its webhook stops waiting for it. The answer
 * comes in seconds; the window only covers a request that was lost, so a real organic lead is
 * never held longer than this.
 */
export const TEST_LEAD_PENDING_WINDOW_MS = 5 * 60 * 1000

export type TestLeadClassification =
  /** A test lead we asked for (the intent carries its id). */
  | "test"
  /** A create for the form is still unanswered: wait for its id before deciding. */
  | "pending"
  /** Nothing of ours: a real lead, or a test made elsewhere (the Testing Tool), which the caller verifies with the network. */
  | "unknown"

/** The test leads we create: the intent is written before the request so a webhook that beats the answer is still told apart. */
export const adsLeadTestLeadIntentService = {
  /** Writes the intent before the network is asked; returns what `resolve` and `discard` need. */
  begin(input: {
    workspaceId: string
    network: string
    formId: string
    createdByUserId?: string | null
  }): Promise<string> {
    return adsLeadTestIntentRepository.record({
      workspaceId: input.workspaceId,
      network: input.network,
      formKey: input.formId,
      createdByUserId: input.createdByUserId,
    })
  },

  resolve: adsLeadTestIntentRepository.resolve,
  discard: adsLeadTestIntentRepository.remove,
  find: adsLeadTestIntentRepository.findByLeadgenId,

  /**
   * Decides whether a lead that just arrived is a test of ours. Only a lead without an ad can be
   * one (the caller passes `hasAd`); a lead with an ad is never held back by a test in flight.
   */
  async classify(input: {
    workspaceId: string
    network: string
    leadgenId: string
    formId: string | null
    hasAd: boolean
  }): Promise<TestLeadClassification> {
    if (input.hasAd) {
      return "unknown"
    }
    const known = await adsLeadTestIntentRepository.findByLeadgenId(input)
    if (known) {
      return "test"
    }
    if (
      input.formId &&
      (await adsLeadTestIntentRepository.hasUnresolved({
        workspaceId: input.workspaceId,
        network: input.network,
        formKey: input.formId,
        since: new Date(Date.now() - TEST_LEAD_PENDING_WINDOW_MS),
      }))
    ) {
      return "pending"
    }
    return "unknown"
  },
}

/** A test lead is told apart by the receipt engine only (and only by a worker that knows it: the floor is raised first); while the old processor runs a test would be taken for a real lead. */
export const assertTestLeadsSupported = async (): Promise<void> => {
  const rollout = await db.transaction((tx) =>
    adsLeadRolloutRepository.readForShare(tx),
  )
  if (rollout?.mode !== "receipts") {
    throw adsLeadException("receiptsNotEnabled")
  }
  await ensureTestLeadFloor()
}
