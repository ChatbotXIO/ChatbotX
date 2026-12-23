import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"

const COUNTED_SINCE_KEY = "adsAttribution.countedSince"

let recorded = false

/**
 * Records, once for the whole deployment, when the facts started being
 * written. Later calls only check this process's memory, so the writer pays
 * one database round trip per process.
 */
export const recordCountedSince = async (): Promise<void> => {
  if (recorded) {
    return
  }
  await instanceSettingRepository.getOrCreate(
    COUNTED_SINCE_KEY,
    new Date().toISOString(),
  )
  recorded = true
}

/** When the facts started being written; null before the first one. */
export const findCountedSince = async (): Promise<Date | null> => {
  const stored = await instanceSettingRepository.get(COUNTED_SINCE_KEY)
  return stored ? new Date(stored) : null
}
