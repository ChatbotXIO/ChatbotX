import type { AdsConversionJobEvaluateTemplateSent } from "@chatbotx.io/worker-config"

type EvaluateTemplateSentData = AdsConversionJobEvaluateTemplateSent["data"]

/**
 * A deliberate no-op that only drains `evaluateTemplateSent` jobs queued by older
 * releases; the `templateSent` occurrence is now stored by the template senders
 * themselves (`chat/handlers/record-template-sent.ts`). Delete with the job type
 * once no release that enqueues it can still be running.
 */
export function handleEvaluateTemplateSent(
  _data: EvaluateTemplateSentData,
): Promise<void> {
  return Promise.resolve()
}
