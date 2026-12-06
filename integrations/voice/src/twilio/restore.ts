import type { TwilioPreviousVoiceConfig } from "@chatbotx.io/database/schema"
import { twilioCredsFromAuth } from "../lib/context"
import { logger } from "../lib/logger"
import type { VoiceAuthValue } from "../schema"
import { restoreTwilioNumber } from "./api"

/** The `IntegrationVoice` columns a number restore needs besides `auth`. */
export type VoiceNumberRestoreTarget = {
  provider: string
  providerNumberId: string | null
  previousVoiceConfig: TwilioPreviousVoiceConfig | null
}

/**
 * What workspace teardown passes the integration's `disconnect`: the row's
 * `auth` plus the number to restore (`inboxToAuth` in business).
 */
export type VoiceDisconnectAuth = VoiceAuthValue & {
  voiceNumber?: VoiceNumberRestoreTarget
}

/**
 * Puts a connected number back on the provider config it had before connect
 * (none → cleared). Best effort: every failure is warn-logged and reported as
 * `"failed"`, never thrown, so a disconnect or a workspace teardown always
 * goes on. The one helper behind the dedicated disconnect (UI/public API) and
 * workspace teardown, so connect and disconnect stay symmetric.
 */
export async function restoreVoiceNumber(p: {
  auth: unknown
  number: VoiceNumberRestoreTarget
  /** Extra fields for the warning (workspaceId, integrationId, ...). */
  log?: Record<string, unknown>
}): Promise<"restored" | "skipped" | "failed"> {
  const { number } = p
  if (number.provider !== "twilio" || !number.providerNumberId) {
    return "skipped"
  }
  try {
    const creds = await twilioCredsFromAuth(p.auth as VoiceAuthValue)
    await restoreTwilioNumber(
      creds,
      number.providerNumberId,
      number.previousVoiceConfig,
    )
    return "restored"
  } catch (error) {
    logger.warn(
      { ...p.log, err: error, numberSid: number.providerNumberId },
      "Restoring the Twilio number's previous voice config failed — disconnecting anyway",
    )
    return "failed"
  }
}
