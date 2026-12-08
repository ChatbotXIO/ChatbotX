import type { TemporaryFileErrorCode } from "@chatbotx.io/database/partials"
import { queueNames } from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { UnrecoverableError } from "bullmq"
import { logJobFailed } from "../lib/create-queue-worker"
import { logger } from "../lib/logger"

/** The row went back to `queued`: BullMQ retries the job. Expected, logged at warn. */
export class DeliveryRetryError extends Error {
  constructor(options: { cause: unknown }) {
    super("Temporary file delivery not applied; retrying", options)
    this.name = "DeliveryRetryError"
  }
}

/** The row is `failed` with `errorCode`: no retry, and the job is kept so its id keeps deduping. */
export class DeliveryFailedError extends UnrecoverableError {
  readonly errorCode: TemporaryFileErrorCode

  constructor(errorCode: TemporaryFileErrorCode) {
    super(`Temporary file delivery failed: ${errorCode}`)
    this.name = "DeliveryFailedError"
    this.errorCode = errorCode
  }
}

/** Expected outcomes are warnings; anything else is a bug or an outage. */
export const logDeliveryJobFailed = (
  job: Job | undefined,
  err: Error,
): void => {
  const isExpected =
    err instanceof DeliveryRetryError || err instanceof DeliveryFailedError
  if (isExpected) {
    logger.warn(
      { err, jobId: job?.id },
      "Temporary file delivery job did not succeed",
    )
    return
  }
  logJobFailed(queueNames.enum.temporaryFileDelivery, job, err)
}
