import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"

const COUNTED_SINCE_KEY = "adsAttribution.countedSince"
const ORDERS_COUNTED_SINCE_KEY = "adsAttribution.ordersCountedSince"

const findMarker = async (key: string): Promise<Date | null> => {
  const stored = await instanceSettingRepository.get(key)
  return stored ? new Date(stored) : null
}

let countedSinceRecorded = false

/**
 * Records, once for the whole deployment, when the facts started being
 * written. The writer pays one database round trip per process.
 */
export const recordCountedSince = async (): Promise<void> => {
  if (countedSinceRecorded) {
    return
  }
  await instanceSettingRepository.getOrCreate(
    COUNTED_SINCE_KEY,
    new Date().toISOString(),
  )
  countedSinceRecorded = true
}

/** When the facts started being written; null before the first one. */
export const findCountedSince = (): Promise<Date | null> =>
  findMarker(COUNTED_SINCE_KEY)

/**
 * When orders started being counted, recorded (write-once) by the first order
 * recount that runs. Orders have their own marker: the conversation one is
 * older, and reusing it would report zero orders for days before they were
 * counted. One read per call; the write happens once for the deployment.
 */
export const findOrRecordOrdersCountedSince = async (): Promise<Date> => {
  const stored = await findMarker(ORDERS_COUNTED_SINCE_KEY)
  if (stored) {
    return stored
  }
  return new Date(
    await instanceSettingRepository.getOrCreate(
      ORDERS_COUNTED_SINCE_KEY,
      new Date().toISOString(),
    ),
  )
}

/** When orders started being counted; null before the first order recount. */
export const findOrdersCountedSince = (): Promise<Date | null> =>
  findMarker(ORDERS_COUNTED_SINCE_KEY)
