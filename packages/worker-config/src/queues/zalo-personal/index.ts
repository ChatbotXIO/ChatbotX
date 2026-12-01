import { Queue } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

/**
 * Dedicated queue for personal Zalo QR logins. A login spends most of its
 * life waiting for a person to scan a code and confirm on the phone (up to
 * three minutes), so it must never hold a slot of a shared queue. The QR
 * image and progress live in Redis (`zaloPersonalQrSessionStore`), never in
 * the job payload.
 */
export const ZaloPersonalJobAction = {
  qrLogin: "qrLogin",
} as const

export type ZaloPersonalJobQrLogin = {
  type: typeof ZaloPersonalJobAction.qrLogin
  data: {
    /** The `zaloPersonalQrSessionStore` login this job drives. */
    sessionId: string
  }
}

export type ZaloPersonalJobData = ZaloPersonalJobQrLogin

/** `zalo-qr-<sessionId>`: one job per login, so a double enqueue is a no-op. */
export const zaloPersonalQrLoginJobId = (sessionId: string): string =>
  `zalo-qr-${sessionId}`

/**
 * One attempt: a retried login would show the user a second QR the dialog
 * never asked for. A failed login ends as `failed` and the user starts again.
 */
const zaloPersonalJobOptions = {
  ...defaultJobOptions,
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: { count: 1000 },
}

export const zaloPersonalQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<ZaloPersonalJobData>(queueNames.enum.zaloPersonal, {
      connection: getQueueConnection(queueNames.enum.zaloPersonal),
      defaultJobOptions: zaloPersonalJobOptions,
    })
