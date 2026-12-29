import { adsLeadRolloutRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { createId } from "@chatbotx.io/utils"
import { logger } from "../logger"
import { ADS_LEAD_HEARTBEAT_INTERVAL_MS, ADS_LEAD_PROTOCOL } from "./protocol"

/** One id per process, shared by its heartbeat and the name of its queue consumers. */
export const adsLeadProcessId = createId()

/** The consumer name the rollout controller matches against a heartbeat (`rawname` of `getWorkers()`). */
export const adsLeadConsumerName = (): string =>
  `leadProtocol=${ADS_LEAD_PROTOCOL};pid=${adsLeadProcessId}`

const state = {
  timer: null as ReturnType<typeof setInterval> | null,
  scannerReady: false,
}

/** Tells the rollout this process runs the receipt scanner (set by the process that consumes the schedule queue). */
export const markAdsLeadScannerReady = (): void => {
  state.scannerReady = true
}

/**
 * Starts the process's heartbeat (once): every 30 seconds the process proves it is alive and
 * which protocol it speaks, so the rollout controller never switches receipts on while an
 * older process is still running. Call from the builder and from every worker process.
 */
export const startAdsLeadHeartbeat = (
  kind: "builder" | "worker",
  build?: string,
): void => {
  if (state.timer) {
    return
  }
  const beat = () =>
    adsLeadRolloutRepository
      .recordHeartbeat({
        nodeId: `${kind}:${adsLeadProcessId}`,
        kind,
        protocol: ADS_LEAD_PROTOCOL,
        build,
        processId: adsLeadProcessId,
        scannerReady: state.scannerReady,
      })
      .catch((err: unknown) => {
        logger.warn({ err, kind }, "ads lead rollout heartbeat failed")
      })
  beat()
  state.timer = setInterval(beat, ADS_LEAD_HEARTBEAT_INTERVAL_MS)
  state.timer.unref()
}
