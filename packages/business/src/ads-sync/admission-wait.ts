import {
  type AdmissionRefusal,
  type AdmissionRequest,
  type AdmissionResult,
  admitBulkRead,
} from "./admission"

/** A refusal the run may sit out: a window that reopens soon. A kill switch or a lost budget store postpones the run at once. */
const WAITABLE_REFUSALS: ReadonlySet<AdmissionRefusal> = new Set([
  "budget",
  "providerThrottled",
])

/** The longest one refusal is waited out (a minute window reopening); a longer one postpones the run. */
const MAX_ADMISSION_WAIT_SECONDS = 60

/**
 * How long one run may wait in total. Far below the 15 minute stall takeover,
 * and the heartbeat is renewed after every wait, so a waiting run keeps its
 * claim.
 */
const MAX_RUN_ADMISSION_WAIT_MS = 10 * 60 * 1000

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/**
 * The admission of ONE run's requests. A refusal whose window reopens within a
 * minute (the workspace's per-minute allowance, the per-second gate) is waited
 * out and the same request admitted again, instead of failing the run: an
 * account that needs more requests than one window allows (TikTok, 75 a
 * minute for one workspace) would otherwise discard its work at the same
 * request every time and never finish. The total wait of a run is bounded;
 * past it, or for a longer refusal, the refusal is returned (the run is
 * postponed, never failed). `heartbeat` runs after each wait and throws when
 * the run was taken over meanwhile.
 */
export function createAdmissionWaiter(input: {
  heartbeat: () => Promise<void>
}): (request: AdmissionRequest) => Promise<AdmissionResult> {
  let waitedMs = 0
  return async (request) => {
    for (;;) {
      const result = await admitBulkRead(request)
      if (result.admitted || !WAITABLE_REFUSALS.has(result.reason)) {
        return result
      }
      const waitMs = result.retryAfterSeconds * 1000
      if (
        result.retryAfterSeconds > MAX_ADMISSION_WAIT_SECONDS ||
        waitedMs + waitMs > MAX_RUN_ADMISSION_WAIT_MS
      ) {
        return result
      }
      await sleep(waitMs)
      waitedMs += waitMs
      await input.heartbeat()
    }
  }
}
